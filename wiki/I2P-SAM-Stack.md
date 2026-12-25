# I2P / SAM Stack

This page documents the I2P integration in detail: the unified SAM v3.1 client (Spec 001), the platform adapters, the WebSocket proxy, the native Android path, and how the service layers work together.

## Unified SAM Client — `packages/shared-i2p` (Spec 001, Zielarchitektur)

Seit Spec 001 existiert **genau eine** SAM-v3.1-Wire-Implementierung: das TypeScript-Paket `packages/shared-i2p`. Android und Desktop verwenden denselben Client (`SamClient`) über einen plattformgerechten Adapter (Verfassung Art. II — Protokoll-Parität):

```
┌──────────────────────────────────────────────────────────┐
│        SamClient  (packages/shared-i2p)                   │
│  Session-Lifecycle · Backoff-Reconnect (1→60 s, gedeckelt)│
│  Outbox (idempotent je msg.id) · NDJSON-Framing            │
│  msg/ack-Loop (< 10 s SLA) · Kontakt-Stream-Cache          │
├──────────────────────────────────────────────────────────┤
│  SamTransport-Contract (der einzige Plattform-Grenzpunkt)  │
│   ├─ line-transport ← node-adapter   (Electron: net→7656) │
│   ├─ line-transport ← ws-adapter     (Web/PWA: sam-proxy) │
│   └─ capacitor-adapter              (Android: Plugin „SAM")│
├──────────────────────────────────────────────────────────┤
│      lokaler I2P-Router (i2pd / I2P-Android, SAM v3.1)    │
└──────────────────────────────────────────────────────────┘
```

Eigenschaften des geteilten Stacks:

- **Wire-Code nur einmal**: `HELLO VERSION`, `DEST GENERATE (SIGNATURE_TYPE=7)`, `SESSION CREATE STYLE=STREAM` (`i2cp.leaseSetEncType=6,4`), `NAMING LOOKUP`, `STREAM CONNECT/ACCEPT` — ausschließlich in `src/sam/*`. Kein I2CP-Neucode (Art. II).
- **NDJSON-Framing**: `{"v":1,"type":"hello"|"msg"|"ack"|"ping"|"pong","id","ts","body"}` pro `\n`-Zeile; Parser hält Split/Merge über TCP-Segmente und toleriert `\r\n`.
- **Ack in-band**: jede eingehende `msg` wird unmittelbar mit einem `ack` (gleiche `id`) über denselben Stream beantwortet — SLA < 10 s.
- **Reconnect**: gedeckelter Backoff 1→2→4→8→15→30→60 s ±20 % Jitter (Recovery ≤ 65 s Worst Case), 5-s-Poll im Zustand `offline`, idempotente Outbox (Replay genau einmal je `msg.id`).
- **i2pd-Besonderheiten**: Client cappt SAM auf 3.1 (keine 3.2/3.3-Optionen), `publishLeaseSet()` nach `SESSION CREATE` (Loopback-CONNECT), b32-Normalisierung wie in `samNative.ts`.
- **Tests**: dieselbe Wire-Suite läuft gegen vier Umgebungen — In-Memory-Sockets, echter TCP-Loopback (Node-Adapter), natives-Plugin-Mock (Capacitor-Adapter) und eine WebSocket-Bridge mit sam-proxy-Semantik (WS-Adapter). `cd packages/shared-i2p && npm test`.

Während der Migration läuft der Desktop parallel weiter: die I2CP-Pfade (`electron/src/i2p/i2cp-*.ts`, `streaming-protocol.ts`) bleiben bis zum grünen Interop-Job (Spec 003) hinter Feature-Flags bestehen und werden danach entfernt (FR-008, T050).

## Two Paths to I2P

SecuChat connects to i2pd's SAM API through one of two paths depending on the platform:

### Browser & Electron — WebSocket Proxy

Browsers cannot open raw TCP connections. The sam-proxy bridges this gap by accepting WebSocket connections and forwarding bytes to i2pd's SAM port.

```
Browser/Electron  ←→  sam-proxy  ←→  i2pd SAM (TCP 7656)
     WS :7657                          TCP :7656
```

The Electron app bundles the SAM proxy internally and starts it automatically on port 7657. For the browser PWA, you run the proxy manually.

### Android — Native Plugin

Android connects directly to i2pd via the native SAM plugin (`services/samNative.ts`), bypassing the WebSocket proxy entirely:

```
Android App  →  samNative (direct TCP)  →  i2pd SAM (TCP 7656)
                                                port 7656
```

This is more efficient and avoids the need for a local Node.js process on Android.

## SAM v3.1 Protocol Flow

`samService` (`services/i2pSam.ts`) implements the full SAM v3.1 handshake. *(Legacy-Pfad vor Spec 001 — der geteilte Stack in `packages/shared-i2p` folgt derselben Sequenz.)*

### Session establishment (main socket)

```
Client → i2pd:   HELLO VERSION MIN=3.1 MAX=3.1
i2pd   → Client: HELLO REPLY RESULT=OK VERSION=3.1

Client → i2pd:   DEST GENERATE SIGNATURE_TYPE=EdDSA_SHA512_Ed25519
i2pd   → Client: DEST REPLY PUB=<base64> PRIV=<base64>

Client → i2pd:   SESSION CREATE STYLE=STREAM ID=sc-<timestamp> DESTINATION=<PRIV>
i2pd   → Client: SESSION STATUS RESULT=OK DESTINATION=<PUB>
```

The session nickname includes a timestamp (`sc-<Date.now()>`) to avoid `DUPLICATED_ID` errors when i2pd keeps an old session alive ~5 minutes after a TCP drop.

### Outbound stream (separate socket per connection)

SAM v3.1 requires **a new WebSocket connection** for each STREAM CONNECT. Reusing the session socket for STREAM CONNECT corrupts the session state in i2pd.

```
[new WebSocket]
Client → i2pd:   HELLO VERSION MIN=3.1 MAX=3.1
i2pd   → Client: HELLO REPLY RESULT=OK VERSION=3.1

Client → i2pd:   STREAM CONNECT ID=sc-<timestamp> DESTINATION=<peer-b32> SILENT=false
i2pd   → Client: STREAM STATUS RESULT=OK
[stream is open — subsequent data is application data]
```

Timeout for STREAM CONNECT is 60 seconds (I2P tunnel builds can take 30–60 s on first attempt).

### Retry logic

`connectTo()` retries up to 3 times on `LeaseSet not found` / `CANT_REACH_PEER` errors, with 10 s / 20 s / 30 s waits between attempts. *(Der geteilte `SamClient` baut stattdessen auf gedeckeltem Backoff und Outbox-Replay — keine Connect-Stürme.)*

### Incoming streams

`samService.startAcceptLoop()` opens a dedicated SAM socket for accepting incoming I2P streams. This means other peers can initiate connections to you — I2P is no longer outbound-only. The accept loop runs continuously and spawns handlers for each incoming connection.

### Reconnect

If the WebSocket drops, `samService` attempts automatic reconnect with exponential backoff (1 s × 2^attempt + jitter, max 30 s, up to 5 attempts). On successful reconnect, the session is restored with the same destination private key but a fresh timestamp-based nickname.

## Address Derivation

An I2P `.b32.i2p` address is derived from the SAM destination public key:

```
b32address = base32(SHA-256(destination_bytes)) + ".b32.i2p"
```

I2P uses a modified Base64 alphabet (`-` instead of `+`, `~` instead of `/`). `computeB32Address()` in `samService` — und im geteilten Paket `destB64ToB32()` in `packages/shared-i2p` — normalisiert das vor dem Hashen.

## i2pService — High-Level API

`i2pService` (`services/i2p.ts`) sits on top of `samService` and provides the application-facing API. *(Nach der Spec-001-Migration ruft sie den `SamClient` aus `packages/shared-i2p` auf.)*

### Identity

Two keys form a user's I2P identity:

| Key | Algorithm | Stored as |
|-----|-----------|-----------|
| Ed25519 keypair | TweetNaCl `nacl.sign.keyPair()` | Base64 in IndexedDB (`i2pPublicKey`, `i2pPrivateKey`) |
| SAM destination | EdDSA_SHA512_Ed25519 from i2pd | Base64 in IndexedDB (`i2pSamDestination`) |

The Ed25519 key is used for the local `.b32.i2p` address during onboarding (before SAM connects). Once SAM connects and a real destination is generated, `i2pAddress` is updated to the SAM-derived b32. This corrects any mismatch that occurs when onboarding happens offline.

### Peer connections

```ts
i2pService.connectToPeer(b32Address)   // opens STREAM CONNECT
i2pService.sendMessage(to, message)    // auto-connects if needed, sends JSON
i2pService.sendFile(to, file)          // chunked transfer (8 KB chunks, max 50 MB)
```

Files are sent as a sequence of JSON messages:
1. `file-offer` — metadata (name, MIME type, size, total chunks)
2. `file-chunk` × N — base64-encoded chunk data
3. `file-complete` — signals end of transfer

### Tunnel readiness check

After `SESSION CREATE`, `i2pService` polls the i2pd web console at `http://127.0.0.1:7070/?page=i2p_tunnels_json` every 5 seconds (up to 2 minutes) to detect when inbound tunnels are established. When `leasesetPublished` becomes `true`, the header dot turns green.

If the web console is unreachable (e.g., it's disabled), the check falls back to SAM connected status. Der geteilte Client erzwingt zusätzlich `publishLeaseSet()` direkt nach `SESSION CREATE`, damit auch passive Peers (die nie selbst verbinden) auffindbar sind.

## SAM Proxy Security

The SAM proxy (`sam-proxy/proxy.mjs`) now includes:

- **Token auth** — clients must authenticate with a token
- **Rate limiting** — prevents connection flooding
- **Command whitelist** — only allowed SAM commands pass through
- **Origin validation** — restricts which origins can connect
- **Max frame size** — prevents oversized WebSocket frames

## Bundled i2pd (Electron)

The Electron app bundles i2pd as an `extraResource`. On launch, the Electron main process starts both i2pd and the SAM proxy internally. Users don't need to install or configure anything separately.

## Key Files

| File | Description |
|------|-------------|
| `packages/shared-i2p/` | **Geteilter SAM-v3.1-Client (Spec 001)** — Wire-Code, Framing, Lifecycle, Outbox, Acks |
| `packages/shared-i2p/README.md` | Architektur, Adapter-Auswahl, Integrationsanleitung |
| `sam-proxy/proxy.mjs` | Node.js WebSocket-to-TCP bridge (with auth/rate limiting) |
| `app/src/services/i2pSam.ts` | SAM v3.1 protocol client (Legacy-Pfad Web/PWA) |
| `app/src/services/i2p.ts` | High-level I2P API (identity, peers, send/receive, accept loop) |
| `app/src/services/samNative.ts` | Native SAM plugin bridge for Android (direct TCP) |
| `app/src/utils/base32.ts` | RFC 4648 Base32 + base64 helpers |

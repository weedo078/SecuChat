# @secuchat/shared-i2p

**EIN SAM-v3.1-Client für alle SecuChat-Plattformen** — Android (Capacitor), Desktop (Electron) und Web/PWA (sam-proxy). Implementiert Spec 001 (Vereinheitlichte I2P-Konnektivitätsschicht) und erfüllt Verfassung Artikel II (Protokoll-Parität): Das Wire-Protokoll existiert genau einmal.

## Architektur

```
┌─────────────────────────────────────────────────────────────┐
│                    SamClient (dieses Paket)                  │
│  Session-Lifecycle · Backoff-Reconnect · Outbox (idempotent) │
│  NDJSON-Framing · msg/ack-Loop · Kontakt-Stream-Cache        │
├─────────────────────────────────────────────────────────────┤
│ SamTransport (Contract, src/adapters/contract.ts)            │
│   ├─ createLineTransport()  ← RawSocketFactory               │
│   │    ├─ node-adapter   (Electron/CI, node:net → 127.0.0.1:7656)
│   │    ├─ ws-adapter     (Web/PWA, sam-proxy ws://…:7657)    │
│   │    └─ (Tests: In-Memory-Sockets + Mock-Router)           │
│   └─ capacitor-adapter  (Android, natives Plugin „SAM“ —     │
│        dokumentierte Abweichung, plan.md Complexity Tracking)│
├─────────────────────────────────────────────────────────────┤
│                lokaler I2P-Router (i2pd / I2P-Android)       │
└─────────────────────────────────────────────────────────────┘
```

- **Wire-Code (HELLO/SESSION/DEST/NAMING/STREAM)**: ausschließlich in `src/sam/*`, über `createLineTransport()` für alle Socket-basierten Plattformen.
- **Android**: das vorhandene native „SAM“-Plugin führt den SAM-Handshake nativ aus (Java); Framing, Lifecycle, Backoff, Outbox und Acks laufen trotzdem in diesem Paket. Wechsel auf ein generisches TCP-Plugin ist transparent (gleicher Contract).
- **Kein I2CP** (Art. II): die Desktop-I2CP-Pfade werden migriert und nach Spec 003 (grüner Interop-Job) entfernt (FR-008, T050).

## Schnellstart

```bash
npm install
npm test        # vitest: 91 Tests — Wire-Suite × 4 Adapter + Unit + Lifecycle
npm run typecheck
```

Die **Wire-Suite** (`test/wire-suite.ts`) läuft unverändert gegen vier Umgebungen (SC-001): In-Memory, echter TCP-Loopback (Node-Adapter), natives-Plugin-Mock (Capacitor-Adapter) und eine WebSocket-Bridge mit sam-proxy-Semantik (WS-Adapter).

## Nutzung (Plattform-Adapter wählen)

### Electron / Node (Desktop, CI)

```ts
import { SamClient, createLineTransport } from '@secuchat/shared-i2p';
import { createNodeAdapter } from '@secuchat/shared-i2p/adapters/node';

const transport = createLineTransport({ socketFactory: createNodeAdapter({ host: '127.0.0.1', port: 7656 }) });
const client = new SamClient({
  transport,
  sessionId: 'securechat',
  destPrivB64: savedIdentity.privB64,      // entschlüsselt aus dem lokalen Store (Art. IV)
  destPubB64: savedIdentity.pubB64,
  onEvent: (event) => { /* status | ready | message | ack | sent | … */ },
  log: (level, msg) => console[level](`[i2p] ${msg}`),  // nur Kurzformen loggen (Art. III)!
});
await client.start();                        // initial → offline+Poll | initializing → ready
const msgId = await client.send(peerB32, pgpArmoredCiphertext);
// msgId über Events korrelieren: kind:'ack', msgId → Zustellbestätigung (US3)
```

### Android (Capacitor)

```ts
import { SamClient } from '@secuchat/shared-i2p';
import { createCapacitorAdapter } from '@secuchat/shared-i2p/adapters/capacitor';
import { registerPlugin } from '@capacitor/core';

const plugin = registerPlugin('SAM');       // natives „SAM“-Plugin (schon vorhanden)
const transport = createCapacitorAdapter({ plugin });
const client = new SamClient({ transport, sessionId: 'securechat' });
client.setLookup(peerB32 => contactsStore.getDestB64(peerB32)); // Plugin hat kein NAMING LOOKUP
await client.start();
```

### Web/PWA (sam-proxy)

```ts
import { SamClient, createLineTransport } from '@secuchat/shared-i2p';
import { createWsAdapter } from '@secuchat/shared-i2p/adapters/ws';

const transport = createLineTransport({ socketFactory: createWsAdapter({ url: 'ws://127.0.0.1:7657' }) });
const client = new SamClient({ transport, sessionId: 'securechat' });
await client.start();
```

## Events des SamClient

| Event | Bedeutung |
|---|---|
| `status` | `initializing` / `ready` / `reconnecting` / `offline` (UI-Anbindung, T032) |
| `ready` | Session aufgebaut (destB64 + b32) |
| `destination-generated` | Frische Identity — **App muss privB64 verschlüsselt persistieren** (Art. IV) |
| `message` | Eingehender Envelope (`from` = b32, Auto-Ack ist schon raus) |
| `ack` | Peer hat `msgId` bestätigt → Message-Store `queued→sent→acked` (T041) |
| `sent` / `send-failed` | Outbox-Zustellversuch |
| `error` | Diagnose (niemals Payloads/Destinations, Art. III) |

## Robustheit (US2)

- Reconnect mit **gedeckeltem Backoff** 1→2→4→8→15→30→60 s ±20 % Jitter; Worst-Case-Recovery ≤ 65 s (SC-003, Kill-Test mit ManualClock).
- Router offline beim Start → Status `offline` + **5-s-Poll**, Erholung ≤ 5 s nach Router-Start.
- **Outbox** replays jede Nachricht exakt einmal pro `msg.id` — In-Flight-Guard gegen Doppelzustellung, Persistenz-Interface (`OutboxStore`) für SQLite (Electron) bzw. Capacitor Preferences (Android).
- Keine Connect-Stürme: Drains nur bei enqueue / Recovery / Retry-Timer (gedeckelt) — Lesson aus `samNative.ts`.

## i2pd-Besonderheiten (Spec 001 Edge Cases)

- ausschließlich `\n`-Zeilenenden (Parser tolerant gegen `\r\n`)
- Client cappt SAM auf **3.1**, keine 3.2/3.3-Optionen
- `SIGNATURE_TYPE=7` (Ed25519) bei `DEST GENERATE`, Session-Option `i2cp.leaseSetEncType=6,4`
- `publishLeaseSet()` nach `SESSION CREATE` (Loopback-CONNECT-Trick), weil i2pd die LeaseSet lazy published — passive Peers bleiben sonst unsichtbar
- b32-Normalisierung (SHA-256 → Base32) identisch zu `samNative.ts`

## Integration in die Apps (Spec 001, T022/T023)

Das Paket liegt außerhalb der App-Ordner (Zielstruktur Spec 002). Bis zum Monorepo-Merge:

1. **Alias setzen** — `app/vite.config.ts`:
   ```ts
   resolve: { alias: { '@secuchat/shared-i2p': path.resolve(__dirname, '../packages/shared-i2p/src/index.ts') } },
   server: { fs: { allow: ['..'] } }
   ```
   und in `app/tsconfig.json` unter `compilerOptions.paths`:
   ```json
   "@secuchat/shared-i2p": ["../packages/shared-i2p/src/index.ts"],
   "@secuchat/shared-i2p/adapters/*": ["../packages/shared-i2p/src/adapters/*.ts"]
   ```
   (`electron/tsconfig.json` analog; der `node:net`-Adapter läuft im Main-Prozess.)
2. **Umschalten hinter Flag** (T022/T023): neuen `SamClient` mit dem plattformgerechten Adapter bauen und neben dem Legacy-Pfad (`samNative` / I2CP) betreiben; umschalten per Flag, bis der Interop-Job aus Spec 003 grün ist (plan.md Complexity Tracking). Erst danach I2CP löschen (T050, FR-008).
3. **Geräte-Smoke-Test** laut `specs/001-unified-i2p-connectivity/quickstart.md` (I2P-Android ≥ 2.14 bzw. i2pd ≥ 3.0, SAM aktiviert; interop-e2e-Skript für zwei lokale Router).

## Abhängigkeiten

Keine Runtime-Abhängigkeiten (offpgp bleibt auf App-Ebene über dem Transport, Art. IV). Dev: TypeScript, vitest, `ws` nur für die Test-Bridge.

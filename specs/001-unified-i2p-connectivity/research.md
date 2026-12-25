# Research: Unified I2P Connectivity (001)

## Befund im Repo (verifiziert, Dezember 2026)

| Plattform | Dateien | Protokoll |
|-----------|---------|-----------|
| Android (Capacitor 8) | `app/src/services/samNative.ts`, `i2pSam.ts`, `i2pPlugin.ts` + natives Plugin „SAM“ | SAM v3.1, TCP 7656; Retry 2/5/10/20/30 s bei `INVALID_ID`/`CANT_REACH_PEER`/`LeaseSet not found`; `publishLeaseSet()`-Workaround (i2pd published LeaseSet lazy); Base64→b32-Normalisierung |
| Desktop (Electron 42) | `electron/src/i2p/i2cp-protocol.ts`, `i2cp-protobuf.ts`, `i2cp-session-creator.ts`, `i2cp-socket-manager.ts`, `streaming-protocol.ts`, `destination-gen.ts`, `i2p-plugin.ts` | I2CP (7654) zu Java-I2P-Router; Boot-Wartezeit 30–60 s (`isI2pAvailable()` 5× Backoff 0/3/7/15/30 s) |
| Web/PWA | `sam-proxy/` (WebSocket 7657 → SAM 7656) | SAM via WebSocket-Proxy |

→ Historisches Interop-Problem ist strukturell: zwei Protokolle, zwei Implementierungen, kein geteilter Code.

## Verifizierte externe Fakten (Stand 2026-12)

- SAM v3 ist das von der I2P-Spec empfohlene Protokoll für Nicht-Java-Clients; TCP 7656, UDP 7655 (Datagramm) — SAM-V3-Spec (geti2p.net), letzte Aktualisierung 2026-07.
- i2pd: SAM v3.0/v3.1 vollständig implementiert; v3.2 nur PING/PONG; v3.3 nur SESSION ADD/REMOVE; PORT/PROTOCOL/HEADER-Optionen werden nicht geparst; ausschließlich `\n`-Zeilenenden — i2pd-Doku (devs/api/SAM).
- i2pd 3.0.0.1 und i2pd-android 3.0.0 (2026-10-24) aktiv gepflegt; i2pd-android liefert SAM default aus (App-Konfig toggelbar).
- I2P-Android 2.14.1 bietet einen SAM-Toggle für Drittanbieter-Apps (Router-Restart nötig).
- `net.i2p.android:router` (Java-Bibliothek) ist für eine TypeScript-App ohne JNI-Bridge unbrauchbar und seit der 0.9.x-Ära eingefroren.
- Kein gepflegter JavaScript-I2CP-Client existiert (npm `i2cp` v0.0.1, 2019).
- Capacitor-TCP-Plugins existieren und werden gepflegt (z. B. `@deedarb/capacitor-tcp-socket` 9.0.1, 2026-12, Android+iOS+Electron) — als Option für einen späteren Plugin-Wechsel notiert.
- TypeScript-SAM-Referenzen: `@diva.exchange/i2p-sam` 5.5.2 (2025-10), `i2p-sam3` 1.0.1 (2026-12) — als Referenz/Adoptionskandidat für `shared-i2p`.

## Evaluierte Optionen

1. **SAM v3.1 überall + geteiltes TS-Modul + externer Router (Android) / gebündeltes i2pd (Desktop) → GEWÄHLT.** Eine Wire-Implementierung, plattformneutral testbar, Android bleibt reines TypeScript.
2. i2pd als JNI-`.so` in die APK einbetten → verworfen: NDK-Build, Foreground-Service, Batterie-/Memory-Tuning und Router-Updates in CI = Dauerlast für einen Solo-Entwickler; i2pd-android existiert nur als APK, nicht als Library.
3. I2CP überall → verworfen: kein JS-Client, riesige clientseitige Protokollfläche (Leaseset-Bau, Sessions, Krypto); SAM-Spec empfiehlt SAM explizit für Nicht-Java.
4. DATAGRAM-Sessions in v1 → verworfen: verlustbehaftet/ungeordnet, zweite Session (UDP 7655), i2pd parst Datagramm-Optionen nicht vollständig. STREAM + in-band Ack deckt Chat ab; Datagramme höchstens später für Presence/Typing.

## Message-/Session-Modell

- Eine STREAM-Session pro App-Instanz: `SESSION CREATE STYLE=STREAM ID=securechat DESTINATION=<priv>`; Destination-Privatkey einmalig via `DEST GENERATE SIGNATURE_TYPE=7` erzeugt, verschlüsselt persistiert; `i2cp.leaseSetEncType=6,4`.
- Inbound: `STREAM ACCEPT` (Router öffnet lokalen Listener → Adapter `listen()`). Outbound: `STREAM CONNECT` pro Kontakt, eine Verbindung gecacht.
- Framing: NDJSON `\n` (i2pd-Konvention): `{"v":1,"type":"hello"|"msg"|"ack"|"ping"|"pong","id":"<uuid>","ts":...,"body":"<openpgp-armored>"}`.
- Ack: in-band über denselben geordneten Stream, Echo der `msg.id`.
- Reconnect in vier Ebenen: (1) Kontroll-Socket → Session-Neuaufbau mit 1→60 s Backoff + Jitter; (2) ECONNREFUSED → 5-s-Poll + UI-Status; (3) Stream-Fehler → frisches `NAMING LOOKUP`, lazy reconnect; (4) nach Session-Restart → re-ACCEPT + idempotenter Outbox-Drain.

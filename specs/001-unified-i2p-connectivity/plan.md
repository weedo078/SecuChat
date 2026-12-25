# Implementation Plan: Vereinheitlichte I2P-Konnektivitätsschicht

**Branch**: `001-unified-i2p-connectivity` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)

## Summary

Ein geteiltes TypeScript-Paket (`packages/shared-i2p`) implementiert SAM v3.1 komplett: Handshake, Session-Management, Streams, NDJSON-Framing, Reconnect mit Backoff und idempotenter Outbox. Plattform-Adapter (Node/Electron, Capacitor/Android, WebSocket-Fallback) adaptieren ausschließlich Sockets. Die Desktop-I2CP-Implementierung wird vollständig ersetzt und entfernt.

## Technical Context

**Language/Version**: TypeScript ≥ 5.9, strict (TS 7 nativ sobald typescript-eslint kompatibel ist)

**Primary Dependencies**: openpgp ^6.3 (Payload), Node `net` (Desktop), natives Capacitor-Plugin „SAM“ (Android, bereits vorhanden); pnpm workspaces + Turborepo (Spec 002)

**Storage**: Schlüssel/Destination im bestehenden verschlüsselten lokalen Store; Outbox: SQLite (Electron, better-sqlite3) bzw. Capacitor Preferences (Android, bis Spec 004 einheitlich)

**Testing**: vitest (Fake-Timer + In-Memory-Socket), Interop-Job in CI (Spec 003: zwei i2pd-Instanzen)

**Target Platform**: Android 10+ (Capacitor 8), Windows/Linux (Electron 42+)

**Performance Goals**: Ack-Roundtrip < 10 s über Router; Session-Wiederaufbau ≤ 65 s Worst Case

**Constraints**: SAM-Port 7656 fix (Android korrigiert 7657→7656 bereits); nur `\n`-Zeilenenden (i2pd); keine SAM-3.2/3.3-Optionen

## Constitution Check

| Artikel | Status | Notiz |
|---------|--------|-------|
| I Kein Server | ✅ | Transport nur I2P |
| II Protokoll-Parität | ✅ (Ziel) | DAS Ziel dieses Features; I2CP-Migration geplant (FR-008); temporäre Flags während Migration dokumentiert |
| III Anonymität | ✅ | Logs nur b32-Präfixe |
| IV E2E | ✅ | OpenPGP bleibt über dem Transport |
| V Eine Codebasis | ✅ | `packages/shared-i2p` |
| VI Interop-Nachweis | ✅ | via Spec 003 verdrahtet |
| VII Wartbarkeit | ✅ | kein neues nativer Code; bestehendes Plugin wiederverwendet |

## Project Structure

### Documentation (this feature)

```text
specs/001-unified-i2p-connectivity/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/shared-i2p/
├── package.json
├── tsconfig.json
├── src/
│   ├── sam/
│   │   ├── types.ts        # Antworttypen + Fehlerklassen
│   │   ├── hello.ts        # HELLO VERSION Handshake
│   │   ├── session.ts      # DEST GENERATE, SESSION CREATE, publishLeaseSet
│   │   ├── stream.ts       # CONNECT/ACCEPT/CLOSE, Kontakt-Verbindungs-Cache
│   │   └── parser.ts       # zeilengetreuer Parser (\n, Segment-Split-Merge)
│   ├── framing/
│   │   ├── ndjson.ts
│   │   └── envelope.ts     # {v,type,id,ts,body} Validierung
│   ├── resilience/
│   │   ├── backoff.ts      # 1→60 s + Jitter
│   │   └── outbox.ts       # idempotentes Replay per msg.id
│   ├── adapters/
│   │   ├── contract.ts     # SocketAdapter-Interface
│   │   ├── node-adapter.ts       # Electron/CI (Node net)
│   │   ├── capacitor-adapter.ts  # Android (natives „SAM“-Plugin)
│   │   └── ws-adapter.ts         # Web/PWA (sam-proxy)
│   └── index.ts
└── test/
    ├── wire-suite.ts       # gemeinsamer Testkatalog (läuft gegen JEDEN Adapter)
    ├── in-memory-socket.ts
    └── *.test.ts
```

**Structure Decision**: Workspace-Paket mit Adapter-Pattern. Der Adapter-Contract ist die einzige Plattformgrenze; App-Ordner enthalten nur Integrationscode (`app/src/services/i2p.ts` bzw. `electron/src/i2p-plugin.ts` rufen `shared-i2p` auf).

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Android-Adapter hängt temporär am nativen „SAM“-Plugin statt an einem generischen TCP-Plugin | Das native Plugin existiert, ist getestet und deckt connect/accept/send ab | Neues generisches TCP-Plugin = Java/NDK-Risiko ohne Mehrwert; der Contract bleibt identisch, ein späterer Wechsel ist transparent |
| I2CP-Pfade bleiben während der Migration hinter Feature-Flags | Doppelbetrieb nötig, bis Interop-Job (Spec 003) grün ist | Sofortiges Löschen bricht Desktop, bevor SAM geprüft ist |

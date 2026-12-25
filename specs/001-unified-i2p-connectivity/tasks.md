---

description: "Task list for 001-unified-i2p-connectivity"
---

# Tasks: Vereinheitlichte I2P-Konnektivitätsschicht

**Input**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [quickstart.md](./quickstart.md)

**Organisation**: nach User Story; `[P]` = parallelisierbar; Pfade gemäß Zielstruktur (Spec 002). Vor dem 002-Merge liegen die Pfade analog in `app/`/`electron/` — T000 legt das Paket an.

## Phase 1: Setup (Shared Infrastructure)

- [ ] T000 Paket `packages/shared-i2p` anlegen (package.json, tsconfig strict, vitest) gemäß plan.md-Struktur
- [ ] T001 [P] `src/adapters/contract.ts`: SocketAdapter-Interface (connect/read/listen/close/Events) + `test/in-memory-socket.ts`
- [ ] T002 [P] `src/sam/types.ts`: SAM-Antworttypen (HELLO REPLY, SESSION STATUS, STREAM STATUS, NAMING REPLY, DEST REPLY) + Fehlerklassen

## Phase 2: Foundational (Wire-Kern) — blockiert alle User Stories

- [ ] T010 `src/sam/parser.ts`: zeilengetreuer Parser (`\n`, tolerant gegen `\r\n`, Split/Merge über TCP-Segmente) + Unit-Tests
- [ ] T011 [P] `src/sam/hello.ts`: HELLO VERSION (MIN=3.0 MAX=3.1)
- [ ] T012 [P] `src/framing/ndjson.ts` + `src/framing/envelope.ts`: Encode/Decode + Validierung (v=1, id=UUID, ts)
- [ ] T013 `src/sam/session.ts`: DEST GENERATE (SIGNATURE_TYPE=7), SESSION CREATE (STYLE=STREAM, i2cp.leaseSetEncType=6,4), publishLeaseSet
- [ ] T014 `src/sam/stream.ts`: STREAM CONNECT/ACCEPT/CLOSE, eine Verbindung pro Kontakt (Cache), NAMING LOOKUP vor CONNECT
- [ ] T015 `src/resilience/backoff.ts`: 1→2→4→8→15→30→60 s + Jitter, Fake-Timer-Tests
- [ ] T016 `src/resilience/outbox.ts`: idempotentes Replay per msg.id, Persistenz-Interface

**Checkpoint**: `test/wire-suite.ts` besteht gegen In-Memory-Socket + Mock-Router

## Phase 3: User Story 1 - Ein SAM-Client, beide Plattformen (P1) 🎯 MVP

**Goal**: Dieselbe Wire-Testsuite besteht auf node-adapter und capacitor-adapter.

**Independent Test**: `pnpm test` im Paket mit beiden Adapter-Runnern.

### Implementation for User Story 1

- [ ] T020 [US1] `src/adapters/node-adapter.ts` (Node `net`) + Wire-Suite-Runner
- [ ] T021 [US1] `src/adapters/capacitor-adapter.ts` (natives „SAM“-Plugin) + denselben Wire-Suite-Runner (Android-Emulator/JSDOM)
- [ ] T022 [US1] `app/src/services/i2p.ts` auf shared-i2p umstellen (Feature-Flag), alte samNative-Pfade deprecaten
- [ ] T023 [US1] `electron/src/main.ts`/`i2p-plugin.ts` auf shared-i2p umstellen; I2CP-Pfad hinter Flag
- [ ] T024 [US1] `src/adapters/ws-adapter.ts`: Web/PWA-Fallback über sam-proxy (identischer Contract)

**Checkpoint**: Beide Apps verbinden über den geteilten Client; SC-001 erfüllt

## Phase 4: User Story 2 - Reconnect & Outbox (P2)

- [ ] T030 [US2] Session-Lebenszyklus (initializing/ready/reconnecting/offline) + 5-s-Poll bei ECONNREFUSED
- [ ] T031 [US2] Outbox-Drain nach Session-Restart (genau einmal, Idempotenz-Tests)
- [ ] T032 [US2] Status-Events an UI (Renderer/Android), Anbindung bestehender Statusanzeige
- [ ] T033 [US2] Kill-Test: Router-Restart ≤ 65 s Recovery, keine Doppelzustellung (vitest fakeTimers)

**Checkpoint**: SC-002 (Reconnect-Teil) und SC-003 erfüllt

## Phase 5: User Story 3 - Framing & Ack (P2)

- [ ] T040 [US3] msg/ack-Austausch über Stream inkl. < 10 s SLA-Test
- [ ] T041 [US3] Message-Store-Anbindung: state queued→sent→acked (app + electron)

**Checkpoint**: SC-002 vollständig

## Phase 6: Migration & Polish

- [ ] T050 `electron/src/i2p/i2cp-*.ts` + `streaming-protocol.ts` löschen; `grep -r I2CP` ohne aktive Treffer (SC-004); CHANGELOG-Eintrag
- [ ] T051 [P] `wiki/I2P-SAM-Stack.md`, `wiki/I2P-Setup.md`, `docs/DEVELOPMENT.md` aktualisieren (neue Architektur, Router-App-Anforderung Android)
- [ ] T052 [P] quickstart-Skript als `scripts/interop-e2e.mjs` committen (Vorbereitung Spec 003)
- [ ] T053 Interop-Job in CI aktivieren (Spec 003) und grün ziehen

## Dependencies & Execution Order

Setup (T000–T002) → Foundational (T010–T016, blockiert alles) → US1 (T020–T024) → US2 (T030–T033) → US3 (T040–T041) → Migration (T050–T053). `[P]`-Tasks innerhalb einer Phase parallel.

## Notes

- Klein committen; Checkpoints nicht überspringen (Verfassung Art. VI).
- Kein I2CP-Neucode (Art. II). i2pd-Besonderheiten nachstellen: nur `\n`, keine 3.2/3.3-Optionen.
- Verbindungsstürme vermeiden: Backoff gedeckelt, Max-Retries pro Aufrufer (Lessons aus samNative.ts connectTo-Sturm).

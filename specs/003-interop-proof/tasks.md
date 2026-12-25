---
description: "Task list for 003-interop-proof"
---

# Tasks: Cross-Platform-Interop-Nachweis

**Input**: [plan.md](./plan.md), [spec.md](./spec.md)

**Organisation**: nach User Story; `[P]` = parallelisierbar.

**Stand (Branch `003-interop-proof`)**: Phasen 1–3 umgesetzt. Der CI-Job
`interop-i2p` läuft auf jedem PR gegen `001-unified-i2p-connectivity` /
`003-interop-proof` und gegen `main` / `develop` — und ist grün: beide
echten i2pd antworten mit `HELLO REPLY RESULT=OK`, der msg→ack-Nachweis
liegt bei 50–60 ms (SLA 10 s).

Der erste Lauf gegen echtes i2pd hat vier echte Protokoll-Divergenzen
aufgedeckt (Beleg: i2pd 2.59.0, `libi2pd_client/SAM.h` und `SAM.cpp`):
`DEST REPLY` ohne `RESULT=`, `SESSION STATUS` mit `DESTINATION=` statt `DEST=`,
HELLO-Pflicht auf **jedem** SAM-Socket und die privaten Keys in
`SESSION STATUS DESTINATION`. Alle vier sind in `packages/shared-i2p` behoben
und durch Regressionstests abgesichert (`test/sam-protocol-parity.test.ts`).

## Phase 1: Fundament (Skript)

- [x] T000 `scripts/interop-e2e.mjs` neu: Modi `mock` (CI) und `real` (lokaler Router-Tunnel), Phasen `handshake` / `interop`, Ausgabe `RESULT=OK`, Exit-Code 0/1 (FR-002)
- [x] T001 `packages/shared-i2p`: `tsx` als devDependency + `package-lock.json` (reproduzierbare CI-Installation)
- [x] T002 Mock-Modus: ein MockSamRouter bedient Node-Adapter (echte TCP-Sockets) und In-Memory-Adapter → msg→ack < 10 s
- [x] T003 Router-Modus: `--mode real` spricht zwei echte i2pd (SAM 7656/7657) an

## Phase 2: CI-Gate

- [x] T010 Job `interop-i2p` in `unified-ci.yml`: `apt-get install i2pd`, zwei Router mit getrenntem Datadir, Health-Wait ≤ 90 s, `timeout-minutes: 10` (FR-001, SC-002)
- [x] T011 Trigger erweitert: `001-unified-i2p-connectivity` und `003-interop-proof` in `push`/`pull_request`
- [x] T012 `packages/shared-i2p`-Testsuite (Wire-Suite × 4 Adapter) im selben Job
- [x] T013 Job in den CI-Summary aufnehmen
- [x] T014 Router-Logs im Fehlerfall ausgeben (Diagnose)

## Phase 3: Dokumentation

- [x] T020 `docs/interop-checklist.md` mit Signaturspalte (wer/wann, Protokollversion) (FR-003)
- [x] T021 `docs/DEVELOPMENT.md`: lokaler Interop-Lauf dokumentiert
- [x] T022 `specs/001-unified-i2p-connectivity/tasks.md`: T053 abgehakt, T050 bleibt beim parallelen Umbau

## Follow-up (nicht in diesem Branch)

- [x] Branch-Protection: `Interop Proof (i2pd + shared-i2p)` als required check auf `001-unified-i2p-connectivity` gesetzt — ein roter Job blockiert den Merge (SC-001)
- [ ] Gerätetest Android ↔ Windows ausführen und `docs/interop-checklist.md` signieren (US2)
- [ ] T050 (I2CP-Löschung) — gehört zum parallelen Umbau auf `shared-i2p` und folgt, sobald dieser Job grün ist

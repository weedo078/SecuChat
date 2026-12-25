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

Der Job war danach flaky: der SAM-Port des zweiten Routers kam nicht
hoch (`connect ECONNREFUSED 127.0.0.1:7657`). Ursache ist nicht der
SAM-Client, sondern die Startreihenfolge von i2pd 2.59.0: `NetDb::Start()`
loest bei leerer NetDB immer den Reseed aus (`libi2pd/NetDb.cpp:66-72`),
`Reseeder::ReseedFromServers()` versucht bis zu 10 HTTPS-Abrufe der
Reseed-Server (`libi2pd/Reseed.cpp`), und die SAM-Bridge startet erst
danach (`daemon/Daemon.cpp:366` -> `libi2pd_client/ClientContext.cpp:62-80`).
Ist ein Reseed-Server vom Runner nicht erreichbar, haengt der Start in
langen TCP-/TLS-Timeouts — die SAM-Bridge kommt dann nicht hoch. Gegenmittel:
`--reseed.file=` auf einen nicht existierenden Pfad — `ProcessSU3File()`
scheitert dann sofort, der Reseed endet ohne Netzwerkzugriff und der
Gate-Job bleibt netzunabhängig (Spec 003: „nur localhost“). Der Boot-Block
liegt jetzt in `scripts/ci/i2pd-ci.sh` (inkl.
Port-Wartezeit per `/dev/tcp`-Verbindungsversuch und einem Neustart als
Reserve); der Handshake-Step wiederholt sich einmal nach einem Neustart.

Auch die Session-Erzeugung hing: `SESSION CREATE` lief in den 70-s-Timeout
("SAM request timed out after 70000ms: SESSION"). Ursache ist der
SAM-Thread selbst, nicht die LeaseSet: Die SAM-Bridge laeuft in i2pd 2.59.0
in einem eigenen Thread (`SAMBridge` erbt von `RunnableService`,
`libi2pd/util.h:176-201`), und mit der Voreinstellung
`sam.singlethread=true` wird die Destination DORT erzeugt
(`libi2pd_client/SAM.cpp:1527-1529`) — inklusive Tunnel-Pool. Ohne Peers
(frisches Datadir, kein Reseed) dreht die Tunnelsuche auf diesem Thread
("Can't select first hop for a tunnel", "Can't find any router, skip
creating tunnel") und der SAM-Thread antwortet nicht mehr. Gegenmittel:
`--sam.singlethread=false` — dann laeuft die Destination im Service des
 Routers, der SAM-Thread bleibt frei und antwortet sofort. Der
Produktcode bleibt unberuehrt; die Einstellung gilt nur fuer die
CI-Router.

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
- [x] T015 Boot-Block nach `scripts/ci/i2pd-ci.sh` ausgelagert: `--reseed.file=` auf einen nicht existierenden Pfad (kein Reseed, kein Netz), Port-Wartezeit per `/dev/tcp`-Verbindungsversuch, Neustart-Reserve; Handshake-Step mit einem Wiederholungsversuch nach Router-Neustart
- [x] T016 CI-Router mit `--sam.singlethread=false`: ohne Peers blockiert die Tunnelsuche sonst den SAM-Thread und `SESSION CREATE` antwortet nie (70-s-Timeout)

## Phase 3: Dokumentation

- [x] T020 `docs/interop-checklist.md` mit Signaturspalte (wer/wann, Protokollversion) (FR-003)
- [x] T021 `docs/DEVELOPMENT.md`: lokaler Interop-Lauf dokumentiert
- [x] T022 `specs/001-unified-i2p-connectivity/tasks.md`: T053 abgehakt, T050 bleibt beim parallelen Umbau

## Follow-up (nicht in diesem Branch)

- [x] Branch-Protection: `Interop Proof (i2pd + shared-i2p)` als required check auf `001-unified-i2p-connectivity` gesetzt — ein roter Job blockiert den Merge (SC-001)
- [ ] Gerätetest Android ↔ Windows ausführen und `docs/interop-checklist.md` signieren (US2)
- [ ] T050 (I2CP-Löschung) — gehört zum parallelen Umbau auf `shared-i2p` und folgt, sobald dieser Job grün ist

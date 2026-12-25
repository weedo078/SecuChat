---
description: "Task list for 003-interop-proof"
---

# Tasks: Cross-Platform-Interop-Nachweis

**Input**: [plan.md](./plan.md), [spec.md](./spec.md)

**Organisation**: nach User Story; `[P]` = parallelisierbar.

**Stand (Branch `003-interop-proof`)**: Phasen 1–3 umgesetzt. Der CI-Job
`interop-i2p` läuft auf jedem PR gegen `001-unified-i2p-connectivity` /
`003-interop-proof` und gegen `main` / `develop` — und ist grün: beide
echten i2pd antworten mit `HELLO REPLY RESULT=OK` und
`SESSION STATUS RESULT=OK` (im Router-Log belegt), der msg→ack-Nachweis
über zwei Adapter (Mock-Router, localhost) liegt bei 50–52 ms (SLA 10 s).

Der Job war zwischenzeitlich rot — nicht am Interop-Nachweis selbst,
sondern am Boot der Router: das Boot-Skript meldete den laufenden Router
als tot (PID-Erkennung ohne `sudo`), und der SAM-Bridge-Nachweis prüfte
auf ein Log-Format, das i2pd 2.59 nicht schreibt (`[7656|7655]`). Der
Fallback startete daraufhin einen zweiten Router auf denselben Ports
("bind: Address already in use") und der Job brach ab. Beides ist in T019
behoben.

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
("SAM request timed out after 70000ms: SESSION"). Die Ursache ist die
**Ready-Regel von i2pd**, nicht der SAM-Thread: i2pd beantwortet
`SESSION CREATE` erst, wenn die Destination „ready" ist
(`libi2pd_client/SAM.cpp:472-479`, Readiness-Timer 3 s), und `IsReady()`
verlangt ein LeaseSet UND mindestens einen Outbound-Tunnel
(`libi2pd/Destination.h:151`). Beides braucht im Normalfall Peers aus dem
I2P-Netz — im hermetischen Gate (Spec 003: „nur localhost") kann die
Antwort also gar nicht kommen. Die Vermutung, der SAM-Thread sei der
Blocker, war falsch: mit `sam.singlethread=true` wird die Destination DORT
erzeugt (`libi2pd_client/SAM.cpp:1527-1529`) und die Tunnelsuche blockiert
den Thread; mit `--sam.singlethread=false` laeuft sie in einem eigenen
Thread (`RunnableClientDestination`) — das ist aber nur die Vorbedingung,
die Ready-Regel bleibt bestehen.

**Loesung: Null-Hop-Session.** i2pd kann Null-Hop-Tunnel erzeugen:
`TunnelPool::SelectPeers()` kehrt bei `numHops <= 0` sofort zurueck, ohne
Peers aus dem NetDB zu waehlen (`libi2pd/TunnelPool.cpp:669`), und
`Tunnels::CreateInboundTunnel()` / `CreateOutboundTunnel()` erzeugen dann
`ZeroHopsInboundTunnel` / `ZeroHopsOutboundTunnel` im Status „established"
(`libi2pd/Tunnel.cpp:1024-1040, 1088-1106`). Das LeaseSet wird lokal
erzeugt (`Destination::UpdateLeaseSet()` ->
`ClientDestination::CreateNewLeaseSet()`, `libi2pd/Destination.cpp:270-276,
1442-1494`) und hat eine gueltige Ablaufzeit (`LocalLeaseSet2`-Konstruktor:
`SetExpirationTime(expirationTime*1000)`, `libi2pd/LeaseSet.cpp:855-950`).
Damit ist `IsReady()` wahr und i2pd antwortet mit `SESSION STATUS
RESULT=OK` — ohne I2P-Netz.

Der Nachweis laeuft so: `SamClient` bekommt optionale `sessionOptions`; der
Interop-Lauf setzt `inbound.length=0` und `outbound.length=0`
(`SamClientOptions.sessionOptions`, `packages/shared-i2p/src/client.ts`).
Die Optionen landen unveraendert in der `SESSION CREATE`-Zeile und werden
von i2pd ueber `SAMBridge::CreateSession()` -> `CreateNewLocalDestination()`
an die Destination gereicht (`libi2pd_client/SAM.cpp:1519-1531,
`libi2pd_client/ClientContext.cpp:392-403`). Die Apps bleiben bei
Real-Tunnels — die Optionen setzt nur der Nachweis. Abgesichert durch
`packages/shared-i2p/test/session-options.test.ts`.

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
- [x] T017 Null-Hop-Session fuer den Real-Modus: `inbound.length=0` / `outbound.length=0` — ohne I2P-Netz erzeugt i2pd Zero-Hops-Tunnel, die Destination wird „ready“, und der Router antwortet mit `SESSION STATUS RESULT=OK` (Ready-Regel: `libi2pd/Destination.h:151`). `SamClientOptions.sessionOptions` reicht die Optionen unveraendert durch; der CI-Step weist die Antwort im Router-Log nach („SESSION STATUS RESULT=OK“)
- [x] T018 Nachweis nur von unseren Routern: `apt-get install i2pd` kann einen Distro-Dienst starten, der den SAM-Port 7656 belegt — unser Router-A bindet ihn dann nicht (`bind: Address already in use`) und der Client spricht mit dem Fremdprozess. Gegenmassnahmen: Dienst stoppen/deaktivieren und alle i2pd-Prozesse vor dem Boot beenden; `boot_router` prueft die eigene SAM-Bridge im Log; `wait_for_sam` prueft die Port-Ownership per PID (`ss -ltnp`)

- [x] T019 CI-Fixes nach dem Dependabot-Major-Bump (#230): (a) `scripts/ci/i2pd-ci.sh` — Router-PID und Lebenszeichen jetzt per `sudo` (ohne `sudo` sieht der Runner die Prozesse des Users `i2pd` nicht, und `kill -0` scheitert an EPERM), die PID-Datei im Datadir als Primaerquelle, und jeder Start beendet zuerst Reste eines Vorgaenger-Routers (per PID-Datei, `ps` und Port-Halter via `ss`; sonst bindet der zweite Router die Ports nicht). Ausserdem liest der SAM-Bridge-Nachweis den Port aus der Router-Log-Zeile statt auf einen exakten String zu pruefen — i2pd 2.59 schreibt `Starting SAM bridge at 127.0.0.1:[7656|7655]` (TCP|UDP), wodurch ein gesundes Router als „keine SAM-Bridge" gemeldet wurde; (b) `electron/tsconfig.json` — TypeScript 7 hat `moduleResolution=node10` und `baseUrl` entfernt (TS5108/TS5102), jetzt `NodeNext`/`NodeNext` mit `paths` relativ zur tsconfig; (c) Legacy-I2CP-Code auf die neuen @noble-Majors geportet (ed25519 v3: `randomSecretKey`, `ed.hashes.sha512` statt `ed.etc.sha512Sync`; hashes v2: `@noble/hashes/sha2.js`) und die vitest-5-Mocks (`vi.fn`) wieder konstruierbar gemacht

## Phase 3: Dokumentation

- [x] T020 `docs/interop-checklist.md` mit Signaturspalte (wer/wann, Protokollversion) (FR-003)
- [x] T021 `docs/DEVELOPMENT.md`: lokaler Interop-Lauf dokumentiert
- [x] T022 `specs/001-unified-i2p-connectivity/tasks.md`: T053 abgehakt, T050 bleibt beim parallelen Umbau

## Follow-up (nicht in diesem Branch)

- [x] Branch-Protection: `Interop Proof (i2pd + shared-i2p)` als required check auf `001-unified-i2p-connectivity` gesetzt — ein roter Job blockiert den Merge (SC-001)
- [ ] Gerätetest Android ↔ Windows ausführen und `docs/interop-checklist.md` signieren (US2)
- [ ] T050 (I2CP-Löschung) — gehört zum parallelen Umbau auf `shared-i2p` und folgt, sobald dieser Job grün ist

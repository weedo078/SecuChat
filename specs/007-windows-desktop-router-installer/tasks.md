# Tasks: Windows-Installer mit I2P-Router und ohne Defender-Geschrei

**Input**: [Design documents](./) — spec.md, research.md
**Prerequisites**: spec.md ✅, research.md ✅

**Tests**: Tests sind OPTIONAL — hier explizit angefordert (Verfassung Art. VI: messbare Akzeptanzkriterien).

**Organization**: Aufgaben sind nach User Story gruppiert; jede Story ist unabhängig testbar.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Kann parallel laufen (verschiedene Dateien, keine Abhängigkeit)
- **[Story]**: Zu welcher User Story die Aufgabe gehört

## Phase 0 — Spec & Vorbereitung

- [x] T001 Spec 007 anlegen: spec.md, research.md, tasks.md (Verfassung Art. VI)
- [x] T002 Branch `feat/windows-desktop-router-installer` von `origin/main` anlegen
- [x] T003 Repository-Gegenprobe: `Add-MpPreference` darf in ausführbarem Code nirgends mehr vorkommen (SC-003)

## Phase 1 — US1: Router läuft nach der Installation

- [x] T004 [P] [US1] `electron/scripts/fetch-i2pd.mjs` — gepinnten i2pd-Release (3.0.0) laden, SHA512 gegen `SHA512SUMS` prüfen, `i2pd.exe` + `i2pd.conf` + `certificates/` nach `electron/resources/i2pd/` entpacken (ZIP-Entpacken ohne neue Abhängigkeit via `node:zlib`)
- [x] T005 [P] [US1] `electron/src/i2p/router-sidecar.ts` — Router-Binär-Auflösung (gepackt `process.resourcesPath`, dev `electron/resources/i2pd`), SAM-Sonde auf 7656, Start mit `--sam.enabled=true --sam.port=7656 --datadir=<userData>/i2pd`, Bereitschafts-Wait ≤ 60 s, Neustart-Supervisor mit Backoff 5/15/30 s
- [x] T006 [US1] `electron/src/main.ts` — Sidecar vor `initializeI2P()` starten; Zustände "Router startet" / "Router gefunden (extern)" an den Renderer; Router beim Beenden der App beenden
- [x] T007 [P] [US1] `electron/electron-builder.json` — `win.extraResources` für `resources/i2pd`; `electron/resources/i2pd/` aus dem Git-Index ausschließen (Build-Artefakt)
- [x] T008 [US1] `electron/package.json` — `prebuild`/`predev` um den i2pd-Fetch erweitern (idempotent, überspringbar) + `test`-Skript
- [x] T009 [US1] Unit-Test `electron/src/i2p/router-sidecar.test.ts` — Binär-Auflösung, Extern-Router-Erkennung, Argument-Set (10 Tests grün)

## Phase 2 — US2: Installation ohne Defender-Geschrei

- [x] T010 [US2] `electron/installer.nsh` löschen und `"include": "installer.nsh"` aus `electron/electron-builder.json` entfernen (FR-007)
- [x] T011 [US2] `electron/electron-builder.json` — NSIS auf Benutzerinstallation umstellen: `perMachine: false`, `requestedExecutionLevel: "asInvoker"`, `allowElevation: false` (FR-008)
- [x] T012 [US2] `.github/workflows/unified-ci.yml` — Windows-Jobs: Signatur-Anschlussstelle (`CSC_LINK`/`CSC_KEY_PASSWORD`) vorbereitet, ohne die Secrets zu erzwingen (FR-011); Nachweis-Schritt für den mitgelieferten Router
- [x] T013 [US2] `build.ps1` — dauerhafte repo-weite Defender-Ausnahme ersetzt durch schmale, temporäre, opt-in Exclusion (FR-013)
- [ ] T014 [US2] Verifikation: Installer-Build ohne UAC-Auslösung; kein `Add-MpPreference` im ausgelieferten Code (SC-002, SC-003)

## Phase 3 — US3/US4: Fremdrouter & Fehlermeldungen

- [x] T015 [US3] `electron/src/main.ts` — kein Router-Start, wenn 7656 bereits antwortet; Status "Router gefunden (extern)" (FR-004)
- [x] T016 [US4] `electron/src/main.ts` — Fehlermeldung mit realem Installationspfad und manueller Prüfanleitung; `setup-i2p`-Skripte als ExtraResource mitliefern, damit der genannte Pfad existiert (FR-009)
- [x] T017 [US4] `electron/scripts/setup-i2p.ps1` — Java-I2P-Version 2.14.1, Probe auf SAM 7656 statt I2CP 7654, Hinweis "SAM muss im Router aktiviert sein" (FR-010)
- [x] T018 [P] [US4] `electron/scripts/setup-i2p.sh` — Probe auf SAM 7656 statt I2CP 7654 (FR-010)
- [x] T022 [US5] `electron/src/i2p/sam-shared.ts` — Node-Adapter aus dem Subpath-Export `adapters/node-adapter.js` laden statt aus `index.js`; Laufzeitprüfung der erwarteten Exporte mit klarer Fehlermeldung (FR-014, FR-015)
- [x] T023 [US5] Regressionstest `electron/src/i2p/sam-shared.test.ts` — Subpath-Export + SAM-Handshake über echtes TCP mit minimalem SAM-Server
- [x] T024 [US5] Live-Nachweis gegen den laufenden i2pd (Handshake mit b32-Adresse) — der Router im Protokoll: `SAM-Handshake` statt reiner TCP-Sonden
- [x] T025 [P] [US5] `electron/src/i2p/sam-identity.ts` — Persistenz der SAM-Identitaet mit BEIDEN Haelften (`sam_identity.b64` + `sam_identity.pub.b64`); unvollstaendiger Altbestand wird verworfen (FR-016)
- [x] T026 [US5] `electron/src/i2p/sam-shared.ts` — `destPrivB64` **und** `destPubB64` an den shared-i2p-Client uebergeben; `destination-generated` persistiert beide Haelften (FR-016)
- [x] T027 [US5] Regressionstests `electron/src/i2p/sam-identity.test.ts` + `sam-shared.test.ts` — beide Haelften persistiert, Restore mit unvollstaendiger Datei verworfen
- [x] T028 [US5] Live-Nachweis: Restore mit gespeicherter Identitaet gegen den laufenden i2pd — Session bleibt stabil, kein `SESSION STATUS without public destination`


## Phase 4 — Doku & Nachweis

- [x] T019 [P] `wiki/Build-and-Deploy.md` — Router-Bundling, Installer-Verhalten, Signatur-Workflow, SmartScreen-Hinweis
- [x] T020 [P] `wiki/I2P-Setup.md` — Desktop-Abschnitt auf gebündelten i2pd-Router aktualisieren
- [x] T021 Verifikation: `cd electron && npm run build`, `electron-builder --win`, Installer-Inhalt geprüft (`resources/i2pd` mit `i2pd.exe` + `i2pd.conf` + 25 Zertifikaten, `resources/scripts`), Testsuite grün (181 Tests) (SC-001, SC-004, SC-005)

# Feature Specification: Windows-Installer mit I2P-Router und ohne Defender-Geschrei

**Feature Branch**: `feat/windows-desktop-router-installer`
**Created**: 2026-12-25
**Status**: Draft
**Input**: User description: "Der Windows-Build installiert I2P nicht. Windows Defender heult rum beim Installieren."

## Problem

Zwei Fehler desselben Installers, die sich gegenseitig verdecken.

**1 — Kein Router im Paket.** `electron/electron-builder.json` listet als `extraResources` nur `app/dist` und `packages/shared-i2p/dist`; das Verzeichnis `electron/resources/` existiert nicht. `electron/src/main.ts` schreibt es im Klartext: *"It does not bundle or start a router itself."* Seit der Spec-001-Migration (i2pd-Bundling → SAM) ist das Router-Bundling ersatzlos entfallen, ohne dass ein Ersatzpfad in den Installer wanderte. Folge: Die Windows-Installation endet mit SecuChat, aber ohne I2P — die App startet, findet keinen SAM-Port und zeigt einen Fehlerdialog, dessen Hinweis `electron\scripts\setup-i2p.ps1` nennt. Dieser Pfad liegt im installierten Paket aber nicht ((`files: ["dist/**/*"]`)), der Dialog verweist ins Leere.

**2 — Defender-Alarm.** `electron/installer.nsh` schreibt bei jeder Installation zwei Defender-Ausnahmen in die Systemrichtlinie:

    Add-MpPreference -ExclusionPath "$INSTDIR\"
    Add-MpPreference -ExclusionPath "$APPDATA\securechat\"

Genau dieses Muster — ein Installer nimmt dem System den Virenschutz — ist für Defender/SmartScreen ein bekanntes Malware-Signal. Zusammen mit `requestedExecutionLevel: requireAdministrator` (UAC-Elevation, obwohl der Installer nichts Admin-Privilegiertes tut) und fehlender Code-Signatur erzeugt das die berüchtigte SmartScreen-Warnung *"Windows hat Ihren PC geschützt"*. Verschärfend: ausgenommen wird `%APPDATA%\securechat\`, während ein I2P-Router seine Daten nach `%APPDATA%\i2pd\` bzw. `%APPDATA%\I2P\` schreibt — die Ausnahme greift für den Router gar nicht, pauschal aber für den gesamten Installationsordner.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Nach der Installation läuft der Router (Priority: P1)

Als Windows-Nutzer will ich, dass nach dem Setup ein funktionierender I2P-Router läuft, ohne dass ich selbst etwas installieren oder konfigurieren muss.

**Why this priority**: Ohne Router ist die App wertlos — genau das ist die gemeldete Beschwerde ("installiert I2P nicht").

**Independent Test**: Installer auf frischem Windows ausführen, SecuChat starten: der Router-Prozess läuft, SAM antwortet auf 127.0.0.1:7656, die App meldet Status "online".

**Acceptance Scenarios**:

1. **Given** eine Windows-Maschine ohne installierten I2P-Router, **When** der SecuChat-Installer durchläuft und SecuChat gestartet wird, **Then** startet SecuChat den mitgelieferten i2pd-Router selbst und meldet nach spätestens 60 s eine erreichbare SAM-Verbindung auf 127.0.0.1:7656.
2. **Given** der Installer ist durchgelaufen, **When** die Dateiübersicht des Installationsordners geprüft wird, **Then** enthält der Ordner `resources/i2pd/i2pd.exe` sowie das Unterverzeichnis `resources/i2pd/certificates/` (i2pd braucht die Zertifikate, um seine eigene Router-Identität zu erzeugen).
3. **Given** der Router läuft, **When** der Nutzer SecuChat schließt, **Then** wird der mit SecuChat gestartete Routerprozess beendet; ein Router, den der Nutzer selbst gestartet hat, bleibt unangetastet.

---

### User Story 2 - Die Installation bleibt von Defender ungestört (Priority: P1)

Als Windows-Nutzer will ich, dass der Installer weder eine UAC-Elevation erzwingt noch die Defender-Konfiguration des Systems verändert.

**Why this priority**: Die Meldung "Windows Defender heult rum beim Installieren" ist der zweite Teil der Beschwerde und der Grund, warum der Installer derzeit als Bedrohung klassifiziert wird.

**Independent Test**: Installer ausführen und dabei prüfen: kein UAC-Dialog, keine `Add-MpPreference`-Aufrufe im Installer-Skript, keine Defender-Ausnahme in der Systemrichtlinie, keine Quarantäne-Meldung zu `SecuChat.Setup.exe`.

**Acceptance Scenarios**:

1. **Given** Windows-Standardkonfiguration mit aktivem Defender, **When** der Installer startet, **Then** erscheint kein UAC-Elevationsdialog und der Installer läuft als Benutzerinstallation (ohne Admin-Rechte) durch.
2. **Given** eine frisch installierte Maschine, **When** die Installation abgeschlossen ist, **Then** enthält die Defender-Ausnahmeliste keinerlei Eintrag, der von diesem Installer stammt — der Installer fasst die Defender-Konfiguration nicht an.
3. **Given** ein Nutzer, der SecuChat in einem anderen Verzeichnis installiert haben möchte, **When** er das Ziel im Installer ändert, **Then** bleibt die Installation ebenfalls ohne Admin-Rechte möglich.

---

### User Story 3 - Ein eigener Router wird nicht verdrängt (Priority: P2)

Als Nutzer mit bereits laufendem I2P-Router will ich, dass SecuChat meinen Router benutzt, statt einen zweiten zu starten.

**Why this priority**: Doppelte Router auf einem Rechner konkurrieren um Ports und NetDB-Ressourcen und erzeugen Verbindungsabbrüche.

**Independent Test**: Router extern starten, dann SecuChat starten: es wird kein zweiter Routerprozess gestartet, SecuChat verbindet sich mit dem externen Router.

**Acceptance Scenarios**:

1. **Given** auf 127.0.0.1:7656 antwortet bereits ein SAM-Port, **When** SecuChat startet, **Then** startet SecuChat keinen eigenen Routerprozess und meldet den Zustand "Router gefunden (extern)".
2. **Given** kein SAM-Port antwortet, **When** SecuChat startet, **Then** startet SecuChat den mitgelieferten Router und meldet währenddessen den Zustand "Router startet".

---

### User Story 4 - Router-Fehler sind unterscheidbar (Priority: P2)

Als Nutzer will ich eine Meldung, die mir sagt, was konkret fehlt — statt eines generischen "I2P-Router nicht erreichbar".

**Why this priority**: Die bisherige Meldung nennt einen Pfad, der im installierten Paket nicht existiert; ohne korrekten Pfad ist die Selbsthilfe unmöglich.

**Independent Test**: Router-Binary absichtlich entfernen, SecuChat starten: die Meldung nennt den tatsächlichen erwarteten Pfad im Installationsordner und den manuellen Befehl zur Behebung.

**Acceptance Scenarios**:

1. **Given** das mitgelieferte Router-Binary fehlt oder ist nicht startbar, **When** SecuChat startet, **Then** nennt die Fehlermeldung den realen Pfad unter dem Installationsordner sowie den PowerShell-Befehl, mit dem der Nutzer den Router manuell prüfen kann.
2. **Given** der mitgelieferte Router ist nicht startbar, **When** SecuChat startet, **Then** unterscheidet die Meldung diesen Fall von "kein Router installiert" und von "Router läuft, SAM nicht aktiviert".

---

### User Story 5 - Die SAM-Verbindung kommt tatsaechlich zustande (Priority: P1)

Als Desktop-Nutzer will ich, dass SecuChat sich nach dem Start wirklich mit dem
Router verbindet — nicht nur, dass ein Routerprozess laeuft.

**Why this priority**: Ein laufender Router, mit dem die App nicht spricht, ist
fuer den Nutzer dasselbe wie kein Router. Genau dieser Fall trat auf: Der Sidecar
startete i2pd korrekt, aber die App baute nie eine SAM-Verbindung auf.

**Independent Test**: Router laeuft, App startet: die App meldet eine SAM-
Verbindung mit b32-Adresse; im Router-Log erscheinen echte SAM-Sitzungen statt
nur TCP-Sonden.

**Acceptance Scenarios**:

1. **Given** ein Router lauscht auf 127.0.0.1:7656, **When** SecuChat startet, **Then** meldet die App eine aktive SAM-Verbindung mit b32-Adresse.
2. **Given** der Electron-Main-Prozess laedt den shared-i2p-Client, **Then** bezieht er den Node-Adapter aus dem Subpath-Export `adapters/node-adapter.js` — der Index `index.js` exportiert ihn bewusst nicht (er bleibt plattformneutral, damit kein `node:net` in den Web-Bundle wandert).
3. **Given** eine frisch generierte SAM-Destination, **When** SecuChat sie persistiert, **Then** speichert sie **beide** Key-Haelften (privat in `sam_identity.b64`, oeffentlich in `sam_identity.pub.b64`); beim naechsten Start wird dieselbe b32-Adresse wiederhergestellt, ohne den Fehler `SESSION STATUS without public destination`.

---

## Requirements

- **FR-001**: Das Windows-Paket enthält den i2pd-Router als ExtraResource: `resources/i2pd/i2pd.exe` plus `resources/i2pd/certificates/`.
- **FR-002**: Die Router-Version ist gepinnt und gegen die `SHA512SUMS` des Upstream-Releases verifiziert; die Integritätsprüfung schlägt bei Abweichung fehl.
- **FR-003**: SecuChat startet den mitgelieferten Router selbst, wenn auf 127.0.0.1:7656 noch kein SAM-Port antwortet.
- **FR-004**: SecuChat startet **keinen** Router, wenn bereits ein SAM-Port antwortet (Fremdrouter bleibt unangetastet).
- **FR-005**: Der gestartete Router wird beim Beenden von SecuChat beendet; ein extern gestarteter Router wird nicht beendet.
- **FR-006**: Die Router-Daten (Keys, NetDB) liegen unterhalb des Electron-`userData`-Verzeichnisses, nicht im Installationsordner.
- **FR-007**: Der Installer verändert die Defender-Konfiguration **nicht** — kein `Add-MpPreference`, kein `Set-MpPreference`, keine Exclusion-Pfade.
- **FR-008**: Die Windows-Installation läuft ohne Admin-Rechte (Benutzerinstallation); es wird keine UAC-Elevation angefordert.
- **FR-009**: Die im Fehlerdialog genannten Pfade existieren im installierten Paket (Setup-Skripte werden als ExtraResource mitgeliefert).
- **FR-010**: Die `setup-i2p`-Skripte prüfen den **SAM**-Port 7656 (nicht mehr I2CP 7654) und benennen die aktuelle Java-I2P-Version.
- **FR-011**: Die CI-Anbindung für Windows-Code-Signatur ist vorbereitet (`CSC_LINK`/`CSC_KEY_PASSWORD`), greift aber nur, wenn die Secrets gesetzt sind.
- **FR-012**: `electron/src/main.ts` implementiert weiterhin **keinen** Wire-Protokoll-Code — der Router liefert nur den SAM-Port (Verfassung Art. II: Protokoll-Parität).
- **FR-013**: Das lokale Build-Skript `build.ps1` setzt **keine dauerhafte, repo-weite** Defender-Ausnahme mehr, sondern nur eine schmale (nur der Router-Ordner), temporäre (wird im `finally` wieder entfernt) und opt-in (Schalter `-AllowDefenderExclusion`) Exclusion. Der Router-Download läuft über `electron/scripts/fetch-i2pd.mjs`.
- **FR-014**: Der Electron-Main-Prozess lädt den Node-Adapter aus dem **Subpath-Export** `shared-i2p/adapters/node-adapter.js`, nicht aus `index.js` — der Index exportiert ihn bewusst nicht (plattformneutral, kein `node:net` im Web-Bundle). Fehlt der Adapter, wirft der Ladeweg eine **klare Fehlermeldung** statt `TypeError: createNodeAdapter is not a function`.
- **FR-015**: Der Typ des geladenen Moduls wird nicht mehr per `as unknown as` weggecastet: die Laufzeit prüft die erwarteten Exporte (`SamClient`, `createLineTransport`, `createNodeAdapter`) und meldet fehlende Funktionen mit Pfad und Build-Hinweis.
- **FR-016**: Die Desktop-App persistiert die SAM-Identitaet mit **beiden** Key-Haelften: privater Destination-Key (`sam_identity.b64`) und oeffentlicher Destination-Key (`sam_identity.pub.b64`). Fehlt eine der beiden Haelften (Alt-Installation), wird die Identitaet verworfen und eine neue Destination erzeugt — ein Restore mit nur dem privaten Key laesst die Session abbrechen (`SESSION STATUS without public destination`, Endlosschleife ready -> reconnecting -> ready).



## Success Criteria

- **SC-001**: Auf einem frischen Windows-System ist nach Installer + App-Start innerhalb von 60 s eine SAM-Verbindung auf 127.0.0.1:7656 aktiv, ohne dass der Nutzer etwas installiert.
- **SC-002**: Der Installer erzeugt keinen UAC-Dialog, legt keine Defender-Ausnahme an und löst keine Defender-/SmartScreen-Warnung zum Installer aus.
- **SC-003**: Kein **ausgelieferter** Code (Installer-Skripte, Electron-Code, CI) verändert die Defender-Konfiguration. `build.ps1` darf ausschließlich die schmale, temporäre, opt-in Exclusion nach FR-013 setzen. Die Doku darf den Begriff als Beschreibung des alten Zustands nennen.
- **SC-004**: Die Router-Integrität ist prüfbar: der Build bricht ab, wenn die SHA512-Summe des Router-Archivs nicht mit `SHA512SUMS` des Upstream-Releases übereinstimmt.
- **SC-005**: Die bestehende Testsuite (Electron + shared-i2p + App) bleibt grün; neue Unit-Tests decken die Router-Erkennung ab.
- **SC-006**: Gegen einen laufenden Router steht eine SAM-Verbindung mit b32-Adresse (Live-Handshake nachgewiesen), und im Router-Log erscheinen echte SAM-Sitzungen.
- **SC-007**: Nach einem App-Neustart stellt SecuChat die SAM-Session mit derselben b32-Adresse wieder her (Identitaet vollstaendig persistiert) — im Log steht kein `SESSION STATUS without public destination`.


## Out of Scope

- Linux-/macOS-Bundling des Routers (dort bleibt es beim System-Router: `apt install i2pd` bzw. Java-I2P).
- Java-I2P als gebündelter Router — i2pd hat SAM ab Werk aktiv, Java I2P nicht; der Java-I2P-Weg bleibt als manueller Setup-Pfad bestehen.
- Kauf eines EV-Code-Signatur-Zertifikats (nur die Anschlussstelle wird vorbereitet).
- Router-Features jenseits von SAM-Transport (Tunnel-Management, Verteilerschlüsselung).

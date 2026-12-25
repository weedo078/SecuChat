# Research: Windows-Installer mit I2P-Router

**Branch**: `feat/windows-desktop-router-installer` | **Datum**: 2026-12-25 | **Spec**: [spec.md](./spec.md)

## Entscheidung 1 — Welcher Router?

| Kandidat | SAM 7656 ab Werk | Größe (Windows) | Admin | Windows-Dienst | Wahl |
|---|---|---|---|---|---|
| **i2pd 3.0.0** (`i2pd_3.0.0_win64_mingw.zip`) | **ja** (`sam.enabled` default true) | 4,9 MB | nein | nein (Kind-Prozess) | **gewählt** |
| Java I2P 2.14.1 | **nein** (muss in `/configclients` aktiviert werden) | ~120 MB inkl. JRE | ja | ja (`i2pwrapper`) | nicht gebündelt |

Belege: i2pd-Doku `sam.enabled` (default true) und die SAM-v3-Spezifikation ("i2pd SAM is enabled by default; Java I2P SAM is not."). Da SecuChat seit Spec 001 ausschließlich SAM spricht, wäre Java I2P ohne zusätzliche, manuelle Aktivierungsschritt unbrauchbar — genau die Art Nutzerhürde, die Spec 005 beseitigen soll. i2pd ist ein einzelnes Kind-Prozess-Binary ohne Dienst und ohne JRE: der kleinste Weg zu "Router läuft nach der Installation".

Java I2P bleibt als **manueller** Pfad über `electron/scripts/setup-i2p.ps1` erhalten (FR-010), jetzt mit korrektem SAM-Port und aktueller Version.

## Entscheidung 2 — Woher kommt das Router-Binary?

**Build-Zeit-Download** (nicht ins Repo eingecheckt): `electron/scripts/fetch-i2pd.mjs` lädt das gepinnte Release-Archiv, prüft die SHA512-Summe gegen `SHA512SUMS` desselben Releases und entpackt `i2pd.exe` + `certificates/` nach `electron/resources/i2pd/`.

- **Version gepinnt**: 3.0.0.
- **Integrität**: SHA512 gegen `SHA512SUMS` (SC-004).
- **GPG**: Die Upstream-Signatur `SHA512SUMS.asc` (R4SAS) wird **nicht** automatisch geprüft — ohne zusätzliche Abhängigkeit nicht machbar. Trust-Anchor ist HTTPS + gepinnte Version; das ist in `research.md` als bewusste Grenze dokumentiert.
- **Keine neue npm-Abhängigkeit** (Verfassung Art. VII): ZIP-Entpacken ist mit `node:zlib` (`inflateRawSync`) selbst implementiert — kein `adm-zip`/`yauzl`.
- **Idempotent**: Existiert das Ziel bereits mit passender Version, wird nicht erneut geladen (`--force` erzwingt).

## Entscheidung 3 — Gegen Defender

Die Ursache des Geheuls ist `electron/installer.nsh` mit zwei `Add-MpPreference -ExclusionPath`-Aufrufen. Das Muster "Installer deaktiviert Teile des Virenschutzes" ist ein bekannter Malware-Indikator und löst zusätzlich die SmartScreen-Warnung aus, weil der Installer zusätzlich Admin-Rechte anfordert und nicht signiert ist.

**Entscheidung**: Der Installer fasst Defender **nicht** an (FR-007) — keine Ausnahme, kein PowerShell-Aufruf. Stattdessen:

- Benutzerinstallation ohne Admin-Rechte: NSIS `perMachine: false`, `requestedExecutionLevel: "asInvoker"`, `allowElevation: false`.
- `installer.nsh` wird gelöscht und aus der electron-builder-Konfiguration entfernt.
- Ein **eigenständiger** I2P-Router braucht keine Ausnahme: i2pd schreibt seine Daten unter `%APPDATA%\i2pd\` bzw. das von uns gesetzte `--datadir` unter `userData`. Da der Router ein von uns gestarteter Kind-Prozess ist, ersetzt die Ausnahme ohnehin nichts Sinnvolles.

Bleibt: SmartScreen meldet weiterhin "Unbekannter Herausgeber", solange kein Zertifikat vorhanden ist. FR-011 bereitet die Signatur-Anschlussstelle vor (`CSC_LINK`), damit ein Zertifikat nur noch als Secret eingetragen werden muss. Dokumentiert in `wiki/Build-and-Deploy.md`.

## Entscheidung 4 — Router-Lebenszyklus

- **Start**: nur wenn auf 127.0.0.1:7656 nichts antwortet (Fremdrouter wird übernommen, US3).
- **Argumente**: `--sam.enabled=true --sam.port=7656 --sam.address=127.0.0.1 --datadir=<userData>/i2pd` — SAM wird explizit gesetzt, weil die i2pd-Doku "SAM is off if not specified" für `sam.port` nennt.
- **Bereitschaft**: TCP-Sonde auf 7656, max. 60 s (SC-001); i2pd braucht beim ersten Start mehrere Sekunden für Datadir und Zertifikate.
- **Beenden**: beim `before-quit`/Prozessende wird nur der von uns gestartete Router beendet (FR-005) — ein Fremdrouter bleibt laufen.
- **Daten**: `--datadir` unter `app.getPath('userData')/i2pd` (FR-006); Schlüssel und NetDB stehen damit nicht im Program-Ordner.
- **Protokoll**: Die App implementiert keinen Wire-Code; sie spricht weiter über `packages/shared-i2p` (Art. II).

## Risiken

| Risiko | Gegenmaßnahme |
|---|---|
| i2pd-Binary gilt bei Defender als PUA/HackTool | i2pd ist ein etabliertes Projekt; Binary selbst ist nicht von uns signiert. Maßnahme: Router läuft nur als Kind-Prozess der App, ohne Admin, ohne Dienst — kein zusätzliches Verhaltensmuster. |
| Erster Router-Start dauert länger als 60 s (NetDB-Reseed) | Der SAM-Port antwortet auch vor vollständiger Tunnel-Integration; die App zeigt "Router startet" und wartet auf Tunnel (Spec 005 Health-UI). |
| Download beim Build schlägt fehl | Klare Fehlermeldung mit manuellem Befehl; `--force` für Neuversuch. |

## Entscheidung 5 — SAM-Identität: beide Key-Hälften persistieren

**Befund aus der Live-Diagnose**: i2pd beantwortet `SESSION CREATE` mit `DESTINATION=<PRIVATE Keys>` (i2pd `libi2pd_client/SAM.cpp:516`) — der **öffentliche** Schluessel kommt ausschliesslich aus `DEST GENERATE`. Die Desktop-App persistierte bisher nur den privaten Key (`sam_identity.b64`). Beim Restore blieb damit `dest` leer, und `packages/shared-i2p/src/sam/session.ts:225-228` warf `SESSION STATUS without public destination`: die Session fiel in einer Endlosschleife ab (ready -> reconnecting -> ready), der Aufrufer meldete `I2P session start timed out (SAM)`.

**Entscheidung**: Die Identitaet wird mit **beiden** Haelften persistiert — `sam_identity.b64` (privat) und `sam_identity.pub.b64` (oeffentlich, aus `destination-generated`/`destB64`). `loadSamIdentity()` liefert nur dann eine Identitaet, wenn beide Dateien vorhanden sind; ein unvollstaendiger Altbestand (nur privat) wird verworfen, damit eine frische Destination erzeugt wird. Ein Restore mit nur dem privaten Key waere namlich nachweislich unbrauchbar (s.o.) — die alte b32-Adresse konnte ohnehin nie genutzt werden.

**Ohne neue Abhaengigkeit** (Art. VII): die Persistenz liegt in einem eigenen Modul `electron/src/i2p/sam-identity.ts` (testbar ohne Electron-Runtime) und reicht `destPrivB64` **und** `destPubB64` an den bestehenden `SamClient` (`packages/shared-i2p/src/client.ts:129-130`) — der Wire-Code in `packages/shared-i2p` bleibt unangetastet (Art. II).

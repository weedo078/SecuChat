# Interop-Checkliste — manueller Geräte-Nachweis (Spec 003, US2)

Der CI-Job `interop-i2p` beweist die Protokoll-Parität **auf localhost**:
zwei Client-Implementierungen tauschen eine Nachricht inkl. Ack aus, und
zwei echte i2pd-Router antworten mit `RESULT=OK`.

Dieses Dokument ergänzt den **einmaligen manuellen Smoke-Test auf echten
Geräten** (Android ↔ Windows). Ohne ihn ist die Aussage „Android und Desktop
sprechen dasselbe Protokoll" nur zur Hälfte belegt: der CI-Job prüft den
Transport auf localhost, nicht den Weg über ein echtes I2P-Netz zwischen zwei
Geräten.

**Zwei Ebenen des Nachweises:**

| Ebene | Was sie belegt | Wie |
|-------|----------------|-----|
| CI-Gate (hermetisch) | Protokoll-Parität der Wire-Spezifikation: msg→ack zwischen zwei Implementierungen über echte TCP-Sockets; zwei echte i2pd antworten mit `RESULT=OK` | `scripts/interop-e2e.mjs --mode mock --phase all` bzw. `--mode real --phase handshake` |
| Geräte-Test (dieses Dokument) | derselbe Nachweis über ein echtes I2P-Netz zwischen zwei Geräten | manueller Ablauf unten |

Im CI-Gate legt der echte i2pd seine Session mit **Null-Hop-Tunneln** an
(`inbound.length=0`, `outbound.length=0`): i2pd antwortet auf
`SESSION CREATE` erst, wenn die Destination „ready" ist — LeaseSet und
Outbound-Tunnel (i2pd 2.59.0, `libi2pd/Destination.h:151`). Ohne I2P-Netz
entstehen die nur ohne Peers. Das ersetzt den Geräte-Test **nicht**: dort
laufen echte Tunnel, echte Peers und echte Zustellung.

**Protokollversion:** SAM v3.1 (`HELLO VERSION MIN=3.0 MAX=3.1`, Antwort
`HELLO REPLY RESULT=OK VERSION=3.1`).

## Voraussetzungen

- [ ] Android-Gerät mit Router-App (I2P-Android ≥ 2.14 oder i2pd-android ≥ 3.0), **SAM aktiviert**
- [ ] Desktop mit lokalem Router (i2pd oder Java I2P) und SAM auf `127.0.0.1:7656`
- [ ] Beide Clients auf demselben Stand (`003-interop-proof` bzw. `001-unified-i2p-connectivity`)
- [ ] Android- und Desktop-Client über `packages/shared-i2p` verbunden (nicht über den alten I2CP-Pfad)

## Ablauf

| # | Schritt | Erwartung |
|---|---------|-----------|
| 1 | Desktop starten | Status „Router online", Session `ready` (Log: `HELLO REPLY RESULT=OK VERSION=3.1`) |
| 2 | Android: Router-App starten, SAM aktivieren | SecuChat zeigt „Router online" |
| 3 | Kontakt-Austausch | Desktop-Adresse (b32) in Android übernehmen, Android-Adresse (b32) im Desktop hinterlegen |
| 4 | Nachricht Android → Desktop | Nachricht erscheint im Desktop-Thread **< 10 s** |
| 5 | Nachricht Desktop → Android | Nachricht erscheint im Android-Thread **< 10 s** |
| 6 | Ack in beiden Richtungen | Zustellstatus „zugestellt" (in-band `ack` mit identischer `msg.id`) |
| 7 | Protokollversion notieren | `VERSION=3.1` aus dem Client-Log |

## UI-Check (Spec 006, SC-005)

Zusätzlich zum I2P-Nachweis wird die Oberfläche geprüft — auf dem **Android-Gerät**
und am **Desktop-Fenster**. Die Prüfpunkte stammen aus den Audit-Befunden in
`specs/006-hig-ui-optimization/audit.md`.

| # | Prüfung | Erwartung |
|---|---------|-----------|
| U1 | Pinch-Zoom auf dem Chat-Thread | Text lässt sich vergrößern (Viewport ohne `user-scalable=no`, C2) |
| U2 | Chat per Swipe nach links löschen | Bestätigungsdialog erscheint — erst danach wird gelöscht (H3) |
| U3 | Quick-Lock-FAB antippen (Chatliste) | FAB ist vollständig sichtbar und überdeckt die Bottom-Nav nicht (H5) |
| U4 | Bottom-Nav „Kontakte" antippen | Kontakte erscheinen als eigener Bereich, nicht als Dialog (H1) |
| U5 | Icon-Button antippen (Header, Chat-Eingabe) | Zielgröße ≥ 44 px, Bedienelement trifft (M1) |
| U6 | Desktop-Fenster auf 800 × 600 verkleinern | Chatliste bzw. Chat sichtbar, keine leere Hauptfläche (C3) |
| U7 | Desktop-Menüleiste, Strg+N / Strg+F / Strg+L | Befehle sind erreichbar und wirken (H6) |
| U8 | Rechtsklick in ein Textfeld | Kontextmenü mit Kopieren/Einfügen erscheint (H6) |

## Signatur
Die Zeile wird **erst nach dem tatsächlichen Test auf dem Gerät** ausgefüllt —
der Nachweis ist ohne Gerätetest nicht gültig.

| Datum | Prüfer | Protokollversion | Commit/Build | Bemerkung |
|-------|--------|------------------|--------------|-----------|
|  |  | SAM v3.1 |  |  |

## Bei Fehlschlag

1. Router-Log sichern (Desktop: `i2pd.log` / Java-I2P-Console; Android: Router-App-Log)
2. Client-Log mit **Kurzformen** sichern (b32-Präfixe, keine Payloads — Verfassung Art. III)
3. `scripts/interop-e2e.mjs --mode mock --phase all` lokal laufen lassen: ist der localhost-Nachweis grün, liegt der Fehler im Netz-/Gerätepfad, nicht in der Wire-Implementierung

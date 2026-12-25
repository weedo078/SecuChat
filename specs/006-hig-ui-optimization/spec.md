# Feature Specification: HIG-UI-Optimierung (Desktop + Android)

**Feature Branch**: `006-hig-ui-optimization` | **Created**: 2026-12-26 | **Status**: Implementiert (Umsetzung: [plan.md](plan.md), [tasks.md](tasks.md))

## Problem

Ein Frontend-Audit nach Apple Human Interface Guidelines (siehe [`audit.md`](audit.md), Apple Design Skill, fünf Lenses, Kontrastwerte berechnet) fand auf Branch `003-interop-proof` (Head `b190f46`) vier Critical- und sieben High-Befunde im geteilten React-Frontend (`app/`, Android/Capacitor + Electron-Desktop): gesperrter Pinch-Zoom, ein leerer Hauptbereich bei Fensterbreiten 768–1023 px, ein Build-blockierender Syntaxfehler sowie eine Tab-Leiste, die Aktionen statt Navigation anbietet; verbleibender Kontrastverstoß: weiße Schrift auf `--destructive` mit 3.46:1. Der schwerste Befund des Erstreviews (`30650f6`) — Primärtext auf Primärgrün mit 1.98:1 — wurde zwischenzeitlich durch dunkle `--primary-foreground`-Tokens behoben (jetzt 8.55:1) und wird hier nur noch per Regressionsprüfung abgesichert. Ohne verbindliche UI-Anforderungen driftet die Qualität bei jedem Feature erneut auseinander; Accessibility-Fehler sind nach Audit-Rubrik Release-Blocker.

**Zitiergrundlage**: Alle FR verweisen auf Befunde in `audit.md` (C1–C4, H1–H7, M1–M6, L1–L5) mit `pfad:zeile` und HIG-Quelle (`hig-page.md › Überschrift`).

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Accessibility-Fundament (P1)

Als Nutzer mit eingeschränktem Sehvermögen möchte ich Text und Steuerelemente lesen und bedienen können, damit SecuChat für mich nutzbar ist.

**Acceptance Scenarios**:

1. **Given** das Theme in `app/src/index.css`, **When** jeder Text-/Icon-Zustand gegen seinen Hintergrund gemessen wird (WCAG 2.x), **Then** erreicht regulärer Text ≤ 17 pt ≥ 4.5:1 und große/fette Schrift ≥ 3:1 — insbesondere `--destructive-foreground` auf `--destructive` (Ist: 3.46:1, Ziel: ≥ 4.5:1, empfohlen 4.92:1 via dunkler Textfarbe `#101318`); der bereits behobene Fall `--primary-foreground` auf `--primary` (jetzt 8.55:1) wird von derselben Prüfung gegen Regression abgesichert.
2. **Given** ein Android-Gerät oder die WebView, **When** der Nutzer die Seite pinch-zoomt, **Then** ist Zoom möglich (kein `user-scalable=no` / `maximum-scale=1.0` in `app/index.html`).
3. **Given** ein Icon-Button auf Mobile (`size="icon"`), **When** seine Zielgröße gemessen wird, **Then** beträgt sie ≥ 44×44 px auf Touch-Layouts (Desktop ≥ 28×28 px, `app/src/components/ui/button.tsx`).
4. **Given** das System meldet `prefers-reduced-motion` (bzw. Reduce Transparency), **When** die App läuft, **Then** laufen Animationen nicht (bzw. Blur-Flächen fallen auf opake Färbung zurück).

### User Story 2 — Navigation & Layout-Parität (P1)

Als Nutzer möchte ich dieselben Funktionen in jeder Fenstergröße auf beiden Plattformen erreichen, damit mir kein Bereich verwehrt bleibt.

**Acceptance Scenarios**:

1. **Given** ein Fenster mit 800–1023 px Breite (Electron `minWidth: 800`) und kein aktiver Chat, **When** die App rendert, **Then** ist die Chatliste sichtbar (Ist: leerer Hauptbereich, `app/src/App.tsx:134,150`).
2. **Given** die Mobile-Bottom-Nav, **When** ein Tab getappt wird, **Then** navigiert er zu einem Top-Level-Bereich (Chats, Kontakte); Aktionen wie „Kontakt hinzufügen“ und „Einstellungen“ sind keine Tab-Ziele mehr (`tab-bars.md › Best practices`).
3. **Given** kein aktiver Chat auf Mobile, **When** der Quick-Lock-FAB sichtbar ist, **Then** überlappt er die Bottom-Nav nicht und ist vollständig tappbar (Ist: FAB hinter Leiste, `QuickLockButton.tsx:24` vs. `MobileNav.tsx:43-52`).
4. **Given** ein Chat wird auf Mobile per Swipe gelöscht, **When** die Aktion auslöst, **Then** fragt die App wie auf Desktop nach (AlertDialog mit Abbrechen) oder bietet Undo an — keine Plattform unterscheidet sich bei irreversiblen Aktionen.
5. **Given** Controls „Archivieren“, „Als gelesen markieren“, „Abmelden“, **When** der Nutzer sie betätigt, **Then** passiert entweder die benannte Wirkung oder das Control existiert nicht mehr (Ist: No-ops in `MobileChatList.tsx:220-223`, `App.tsx:142-145`, `Header.tsx:167-170`).

### User Story 3 — Desktop-Konventionen (P2)

Als Desktop-Nutzer möchte ich Menüleiste, Shortcuts und Kontextmenü nutzen, damit SecuChat sich wie eine Desktop-App bedienen lässt.

**Acceptance Scenarios**:

1. **Given** die Electron-App, **When** die Menüleiste geöffnet wird, **Then** sind alle Kernbefehle erreichbar (Kontakt hinzufügen, Kontakt teilen, Chatliste, Sperren, Einstellungen) plus Bearbeiten-Rolle für Zwischenablage (`designing-for-macos.md › Best practices`).
2. **Given** ein Textfeld, **When** der Nutzer rechtsklickt, **Then** erscheint ein Kontextmenü (Kopieren/Einfügen).
3. **Given** Standard-Shortcuts (Strg+N neu, Strg+F Suche, Strg+L sperren), **When** gedrückt, **Then** lösen sie die benannten Befehle aus.
4. **Given** ein Fenster wird verkleinert bis `minWidth`, **Then** bleibt die Bedienung vollständig (kein tote Zone, siehe US-2-1).

### User Story 4 — Craft & Copy-Konsistenz (P3)

Als aufmerksamer Nutzer möchte ich konsistente Benennung, Zustände und Inhalte, damit die App fertig wirkt.

**Acceptance Scenarios**:

1. **Given** Einstellungen → „Helles Design“, **When** der Umschalter betätigt wird, **Then** verändert sich die Darstellung sichtbar ODER der Toggle ist entfernt (Ist: ohne Wirkung, `Settings.tsx:82-93` + `index.css` ohne Light-Tokens + `ThemeProvider` ungemountet).
2. **Given** eine Chatzeile, **Then** zeigt sie die letzte Nachricht als Vorschau, nicht durchgängig „Online/Offline“ (`Sidebar.tsx:219-220`, `MobileChatList.tsx:394-396`).
3. **Given** die App-Oberfläche und Konfigurationen, **Then** ist der Produktname durchgängig „SecuChat“ (Ist: „SecureChat“ in `app/index.html:29`, `Header.tsx:94`).
4. **Given** alle sichtbaren und Screenreader-Texte, **Then** stammen sie aus `app/src/locales/{de,en}.json` (Ist: hardcodierte Strings in `QuickLockButton.tsx:25,37`, `MobileNav.tsx:141`).
5. **Given** `delivered` vs. `read` einer Nachricht, **Then** unterscheiden sie sich nicht nur über Farbe (Ist: `CheckCheck` grau/blau, `ChatView.tsx:236-238`).

## Requirements

- **FR-001**: Theme-Tokens in `app/src/index.css` erfüllen WCAG-Kontrast (≥ 4.5:1 normal, ≥ 3:1 groß/fett) in jedem aktiven Zustand; `--destructive-foreground` wird dunkel gesetzt (Zielwert in `audit.md` C1), der bereits vollzogene `--primary-foreground`-Fix (8.55:1) wird durch dieselbe Prüfung gesichert. Ein Skript prüft die Token-Paare (Muster: `scripts/contrast.mjs` des Apple-Design-Skills).
- **FR-002**: `app/index.html` entfernt `user-scalable=no` und `maximum-scale=1.0` aus dem Viewport-Meta.
- **FR-003**: `app/src/components/custom/ChatView.tsx:50` wird zu `const [messageText, setMessageText] = useState('');` repariert; `npm run build` (App) muss grün sein.
- **FR-004**: Der Mobile/Desktop-Wechsel folgt einem einzigen Breakpoint (`md` = 768 px): Chatliste sichtbar, wenn kein Chat aktiv ist, in jeder Breite; `MobileNav` unter `md`, Desktop-Sidebar ab `md`. Die 768–1023-px-Totzone wird dadurch geschlossen.
- **FR-005**: `MobileNav` enthält nur Navigation (Chats, Kontakte); „Kontakt hinzufügen“/„Einstellungen“ wandern in Kopfzeile/Kontext; `activeTab` spiegelt den realen Bereich.
- **FR-006**: Quick-Lock-FAB und Bottom-Nav überlappen sich nicht (FAB oberhalb der Nav oder Lock-Icon in der Nav).
- **FR-007**: Chat-Löschen auf Mobile verhält sich wie auf Desktop: Bestätigungsdialog oder Undo; irreversible Aktionen sind auf beiden Plattformen gleich geschützt.
- **FR-008**: Tote Controls (Archiv-Swipe ohne Handler, „Als gelesen“-No-op, Logout ohne `onClick`) werden funktionsfähig gemacht oder entfernt.
- **FR-009**: Die Sidebar rendert ihre Delete-Aktion ohne Hover-Abhängigkeit (auf Touch sichtbar/erreichbar), Desktop-Hover darf zusätzlich bleiben.
- **FR-010**: Electron registriert eine App-Menüleiste (inkl. Bearbeiten-Rolle), Kontextmenü-Handler für Textfelder und die Standard-Shortcuts Strg+N / Strg+F / Strg+L.
- **FR-011**: Icon-Buttons erreichen auf Touch-Layouts ≥ 44×44 px (Mobile-Default), Desktop ≥ 28×28 px; zwischen benachbarten Icon-Buttons ≥ 8 px Abstand.
- **FR-012**: Bei `prefers-reduced-motion` laufen keine App-Animationen; Blur-Flächen (`backdrop-blur-*`) haben einen opaken Fallback.
- **FR-013**: Der Design-Toggle in Einstellungen wird entfernt ODER vollständig implementiert (Light-Tokens + `ThemeProvider` mounten + `prefers-color-scheme`/`nativeTheme` folgen). Entscheidung wird in `plan.md` dokumentiert (Empfehlung Audit: entfernen).
- **FR-014**: Chatlisten zeigen die letzte Nachricht als Vorschau (gekürzt); Anwesenheit erscheint nur als Avatar-Punkt.
- **FR-015**: Kein hartcodierter UI-String außerhalb der Locales; Produktname einheitlich „SecuChat“.
- **FR-016**: Nachrichtenzustände unterscheiden sich nicht ausschließlich über Farbe (Form/Text zusätzlich); Status-Icons ≥ 14 px.
- **FR-017**: Chat-Eingabe wird mehrzeilig (auto-growable Textarea, Enter sendet, Shift+Enter = Umbruch).

## Success Criteria

- **SC-001**: Kontrast-Skript über alle Theme-Zustandspaare meldet 0 Verstöße gegen die Grenzen aus FR-001 (light/dark — im Ist nur dark aktiv).
- **SC-002**: `grep "user-scalable=no" app/index.html` liefert kein Ergebnis; der Build läuft (`npm run build` in `app/` und `electron/`).
- **SC-003**: Playwright/Electron-Smoke: Fenster auf 800×600 und 1400×900 — Chatliste bzw. Chat sichtbar, alle Nav-Ziele erreichbar; keine Überlappung FAB/Nav bei Mobile-Viewport 390×844.
- **SC-004**: axe-core-Lauf über Onboarding, Chat, Kontakt-Import, Einstellungen meldet keine Critical/Serious-Verstöße.
- **SC-005**: Manueller Geräte-Check (Android): Pinch-Zoom möglich, Swipe-Delete fragt nach, FAB tappbar — protokolliert in `docs/interop-checklist.md` (Spalte UI-Check, Muster aus Spec 003).

## Out of Scope

- Light-Theme-Ausbau über FR-013-Option „entfernen“ hinaus (kein zweites Token-Set in dieser Spec).
- Liquid-Glass-/Material-Redesign, iOS-Build, Widgets/Live-Activities, iPhone-Duo-Anpassungen.
- Umstellung von Lucide auf SF Symbols; Branding-/Icon-Redesign.
- Protokoll-/Krypto-Änderungen (Artikel II/IV der Verfassung unberührt; Spec 001/003/004 unangetastet).

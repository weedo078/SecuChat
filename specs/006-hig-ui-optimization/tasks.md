---
description: "Aufgabenliste Spec 006 — HIG-UI-Optimierung (alle 22 Audit-Befunde)"
---

# Tasks: HIG-UI-Optimierung (Desktop + Android)

**Input**: [plan.md](plan.md), [spec.md](spec.md), [audit.md](audit.md)
**Befunde**: C1–C4 (Critical), H1–H7 (High), M1–M6 (Medium), L1–L5 (Low)
**Tests**: Kontrast-Skript (verpflichtend, SC-001), Build-Gate (SC-002); Playwright/axe-Smoke und Geräte-Check bleiben manuell (SC-003–SC-005).

## Format

`[ID] [P?] [Story] Description` — **[P]** = parallelisierbar, **[Story]** = User Story aus spec.md.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Gemeinsame Grundlagen für alle User Stories.

- [x] T001 [P] Kontrast-Skript `app/scripts/contrast.mjs` anlegen (WCAG-2.x, Token-Paare aus `app/src/index.css`) + npm-Script `contrast` in `app/package.json`
- [x] T002 [P] Neue i18n-Schlüssel in `app/src/locales/de.json` und `app/src/locales/en.json` ergänzen (mobileNav, contacts, chat.preview, status, lock, menu)
- [x] T003 [P] `app/src/components/ui/button.tsx`: Touch-Ziele — `icon` = 44 px mobil / 36 px Desktop, `icon-sm`, `icon-lg`, neue Variante `icon-fab` (M1/FR-011)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Design-Tokens und Grundlayout, die alle Stories tragen.

- [x] T004 `app/src/index.css`: `--destructive-foreground` auf `hsl(220 20% 8%)` setzen → 4.95:1 auf `--destructive` (C1/FR-001)
- [x] T005 `app/src/index.css`: doppeltes `hsl()` in Scrollbar, `::selection`, `security-glow`, Autofill entfernen (L2)
- [x] T006 `app/src/index.css`: `prefers-reduced-motion` und `prefers-reduced-transparency` Zweige + `.touch-target`-Utility (M5/FR-012)
- [x] T007 `app/index.html`: `user-scalable=no`/`maximum-scale=1.0` entfernen (C2/FR-002) + Titel auf „SecuChat" (L3/FR-015)

**Checkpoint**: Tokens und Layout-Grundlage stehen — User Stories können starten.

---

## Phase 3: User Story 1 — Accessibility-Fundament (P1) 🎯 MVP

**Goal**: Kontrast, Zoom, Touch-Ziele, Motion/Transparency.

**Independent Test**: `npm run contrast` meldet 0 Verstöße; Viewport ohne Zoom-Sperre; Icon-Buttons ≥ 44 px auf Mobile.

- [x] T008 [P] [US1] Kontrast-Skript ausführen und C1 sowie Primär-Fix verifizieren (SC-001)
- [x] T009 [P] [US1] `app/src/components/custom/ChatView.tsx`: Status-Icons — eindeutige Form für „gelesen", ≥ 14 px, Textlabel für Screenreader (M2/FR-016)
- [x] T010 [P] [US1] `app/src/components/custom/ChatView.tsx`: Nachrichtentext auf 16 px mobil (`text-base md:text-sm`) (Craft-Notiz)
- [x] T011 [US1] `app/src/components/custom/ChatView.tsx`: Icon-Button-Abstände ≥ 8 px (`gap-1` → `gap-2`) (FR-011)

**Checkpoint**: US1 erfüllt — Kontrast-Skript grün, kein Zoom-Sperr-Flag, Touch-Ziele geprüft.

---

## Phase 4: User Story 2 — Navigation & Layout-Parität (P1)

**Goal**: Ein Breakpoint, ehrliche Tabs, kein Überlappen, gleiche Löschregeln, keine toten Controls.

**Independent Test**: Fenster 800×600 und 1400×900 zeigen Chatliste/Chat; 390×844 ohne FAB/Nav-Überlappung; Swipe-Löschen fragt nach.

- [x] T012 [US2] `app/src/App.tsx`: ein Breakpoint `md` — Sidebar ab `md` dauerhaft, Chatliste ohne aktiven Chat in jeder Breite, ChatView ab `md` immer (C3/FR-004)
- [x] T013 [US2] `app/src/components/custom/MobileNav.tsx`: nur Navigation (Chats, Kontakte), `activeTab` spiegelt den Bereich, Kontakte-Aktion wandert in die View (H1/FR-005)
- [x] T014 [US2] `app/src/components/custom/MobileContactsList.tsx`: neuer Kontakte-Screen (Liste + „Kontakt hinzufügen" in der Kopfzeile) (H1/FR-005)
- [x] T015 [US2] `app/src/components/custom/QuickLockButton.tsx`: FAB oberhalb der Bottom-Nav (`bottom-20`) + i18n-Label (H5/FR-006, L1/FR-015)
- [x] T016 [US2] `app/src/components/custom/ConfirmDeleteChatDialog.tsx`: gemeinsamer Lösch-Bestätigungsdialog für Mobile und Desktop (H3/FR-007)
- [x] T017 [US2] `app/src/components/custom/MobileChatList.tsx`: Löschpfad über den gemeinsamen Dialog; Archiv-Swipe und „Als gelesen"-No-op entfernen (H3/H4/FR-007, FR-008)
- [x] T018 [US2] `app/src/contexts/AppContext.tsx`: `logout()` implementieren; Header-„Abmelden" verdrahten (H4/FR-008)
- [x] T019 [US2] `app/src/components/custom/Sidebar.tsx`: Delete-Button ohne Hover-Abhängigkeit sichtbar (H2/FR-009)
- [x] T020 [US2] `app/src/App.tsx`: expliziter Close-Button im mobilen Sheet (Platform-Notiz Audit)

**Checkpoint**: US2 erfüllt — kein leerer Bereich, Tabs navigieren, Löschen fragt überall nach, keine No-ops.

---

## Phase 5: User Story 3 — Desktop-Konventionen (P2)

**Goal**: Menüleiste, Shortcuts, Kontextmenü.

**Independent Test**: Fenster 800×600: alle Befehle über Menü erreichbar; Rechtsklick im Textfeld zeigt Kontextmenü; Strg+N/F/L wirken.

- [x] T021 [US3] `electron/src/main.ts`: App-Menüleiste (File/Edit/View/Help) mit Befehlen + Rollen + Accelerators (H6/FR-010)
- [x] T022 [US3] `electron/src/preload.ts`: Kanal `menu:command` in die Allowlist + `onMenuCommand`-Bridge (FR-010)
- [x] T023 [US3] `app/src/App.tsx`: Menü-Befehle im Renderer abbilden (add-contact, share-contact, open-chats, lock-app, open-settings, focus-search, new-chat) (FR-010)
- [x] T024 [US3] `electron/src/main.ts`: Kontextmenü-Handler für Textfelder (Kopieren/Einfügen) (H6/FR-010)

**Checkpoint**: US3 erfüllt — Menü, Shortcuts und Kontextmenü funktionieren.

---

## Phase 6: User Story 4 — Craft & Copy-Konsistenz (P3)

**Goal**: Kein wirkungsloser Toggle, Vorschau statt „Online/Offline", einheitliche Marke, keine hartkodierten Strings, mehrzeilige Eingabe.

**Independent Test**: Kein Light-Toggle in den Einstellungen; Chatliste zeigt letzte Nachricht; Produktname überall „SecuChat"; kein hartcodierter UI-String; Eingabe wächst mit.

- [x] T025 [US4] `app/src/components/custom/Settings.tsx`: Light-Toggle entfernen; `app/src/components/ThemeProvider.tsx` aufräumen; `app/src/main.tsx` dunkel fest verankern (H7/FR-013)
- [x] T026 [US4] `app/src/contexts/AppContext.tsx`: Chat-Vorschau (`chatPreviews`) aus der verschlüsselt gespeicherten letzten Nachricht (M6/FR-014)
- [x] T027 [US4] `app/src/components/custom/Sidebar.tsx` + `MobileChatList.tsx`: letzte Nachricht als Vorschau, Anwesenheit nur am Avatar (M6/FR-014)
- [x] T028 [US4] `app/src/components/custom/Header.tsx`: Branding „SecuChat", Status als Punkt **+** Kurzwort (L3/FR-015, Craft-Notiz)
- [x] T029 [US4] `app/src/components/custom/MobileNav.tsx` + `QuickLockButton.tsx`: `aria-label` aus den Locales (L1/FR-015)
- [x] T030 [US4] `app/src/components/custom/ChatView.tsx`: mehrzeilige Auto-Grow-`Textarea` (Enter senden, Shift+Enter Umbruch) (M3/FR-017)
- [x] T031 [US4] `app/src/components/custom/Sidebar.tsx`: Account in die Kopfleiste, Einstellungen nur noch im Benutzermenü (M4)

**Checkpoint**: US4 erfüllt — kein toter Toggle, konsistente Marke, Vorschau, i18n, mehrzeilige Eingabe.

---

## Phase 7: Low-Findings & Polish

- [x] T032 [P] [US4] `app/src/components/custom/MobileNav.tsx`: Unread-Badge mit Zahl statt Punkt (L4)
- [x] T033 [P] [US4] `app/capacitor.config.ts`: Splash auf App-Ready verkürzen (`launchAutoHide`) (L5)
- [x] T034 [P] [US4] `docs/interop-checklist.md`: UI-Check-Spalte (Pinch-Zoom, Swipe-Bestätigung, FAB tappbar) für SC-005
- [x] T035 Verifikation: `npm run build` (app), `npm run build` (electron), `npm run lint`, `npm run contrast`
- [x] T036 Commit(s) auf `006-hig-ui-optimization`, Push, PR-Beschreibung aktualisieren

---

## Dependencies & Execution Order

- **Phase 1 → 2**: Setup vor Foundational; Foundational blockiert alle User Stories.
- **US1** unabhängig von US2–US4; **US2** ist Voraussetzung für die mobile Navigation (US4 nutzt denselben i18n-Stand).
- **US3** unabhängig von US1/US2/US4 (eigener Electron-Kanal).
- **T026** (Vorschau) vor **T027** (Verwendung in den Listen).

## Parallel Opportunities

- T001, T002, T003 parallel (unterschiedliche Dateien).
- T004–T007 parallel (unterschiedliche Dateien), T004/T005/T006 alle in `index.css` → T004 → T005 → T006 seriell.
- T009, T010, T011 parallel (gleiche Datei → seriell).

## Implementation Strategy

1. Phase 1 + 2 (Foundational) — Foundation ready.
2. Phase 3 (US1) — Accessibility-Fundament, verifiziert über Kontrast-Skript und Build.
3. Phase 4 (US2) — Layout/Navigation, verifiziert über Build + manuellen Smoke.
4. Phase 5 (US3) — Desktop-Konventionen.
5. Phase 6 (US4) — Craft & Copy.
6. Phase 7 — Low-Findings, Verifikation, PR.
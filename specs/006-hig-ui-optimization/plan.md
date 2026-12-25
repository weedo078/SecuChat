---
description: "Umsetzungsplan Spec 006 — HIG-UI-Optimierung (Desktop + Android)"
---

# Umsetzungsplan: HIG-UI-Optimierung (Spec 006)

**Feature Branch**: `006-hig-ui-optimization` | **Basis**: `001-unified-i2p-connectivity` @ `e194230` | **Stand**: 2026-12-26

**Input**: [spec.md](spec.md) (Quelle der Wahrheit), [audit.md](audit.md) (Befunde), [tasks.md](tasks.md)

---

## Ziel

Alle 22 Befunde des Frontend-Audits (4 Critical, 7 High, 6 Medium, 5 Low) werden
**im Code** umgesetzt — nicht nur spezifiziert. Der PR bleibt damit der einzige
Ort, der Audit, Spezifikation und Umsetzung trägt.

## Offene Entscheidungen → getroffene Entscheidungen

| FR | Optionen | **Entscheidung** | Begründung |
|----|----------|------------------|------------|
| FR-013 (H7) | Light-Toggle entfernen **oder** Light-Theme vollständig bauen | **Entfernen** (Audit-Empfehlung, vom Nutzer bestätigt) | Dunkel ist die produktgetriebene Identität; ein zweites Token-Set wäre ein eigenes Feature. `ThemeProvider` wird entfernt, `index.css` behält ausschließlich die dunklen Tokens. Ein Umschalter ohne Wirkung (H7) existiert damit nicht mehr. |
| FR-007 (H3) | AlertDialog **oder** Undo-Toast | **AlertDialog, identisch zu Desktop** (bestätigt) | Gleiche Regel auf beiden Plattformen; die irreversible Aktion ist damit überall gleich geschützt. Undo ist zusätzlicher Produkt-Scope. |
| FR-005 (H1) | Eigener Kontakte-Screen **oder** bestehender `ContactManager`-Dialog | **Eigener Kontakte-Screen** (bestätigt) | Eine Tab-Leiste muss navigieren, keine Aktion auslösen (`tab-bars.md › Best practices`). Ein Dialog als Tab-Ziel wäre genau der Befund H1. |
| H6-Menüsprache | Deutsch **oder** Englisch | **Englisch** (bestätigt) | Menüleiste und Kontextmenü sind natives Desktop-Chrome; Electron/Windows-Konvention ist englisch, unabhängig von der App-Sprache. |

## Architektur-Entscheidungen

### A1 — Ein Breakpoint `md` statt drei (C3 / FR-004)

Vorher: `MobileChatList` nur unter `lg`, `ChatView` ab `lg`, `MobileNav` unter `md`
→ 768–1023 px Hauptbereich leer.

Nachher: **eine** Grenze bei `md` (768 px).

- `< md`: Mobile — Bottom-Nav (Chats/Kontakte), Chatliste ohne aktiven Chat, ChatView mit aktivem Chat.
- `>= md`: Desktop — Sidebar dauerhaft sichtbar, ChatView immer, keine Bottom-Nav.
- 768–1023 px: Desktop-Layout mit sichtbarer Sidebar → Totzone geschlossen
  (Electron `minWidth: 800` ⇒ das Fenster landet nie mehr in einer leeren Zone).

### A2 — Mobile-Nav trägt Navigation, Kopfleisten tragen Aktionen (H1 / FR-005)

`MobileNav` kennt nur `chats` und `contacts`. Beide Ziele sind **Bereiche** mit
eigenem Screen-State (`activeTab` in `App.tsx`). „Kontakt hinzufügen" wandert
in die Kopfzeile des Kontakte-Screens, „Einstellungen" in das Benutzermenü des
Headers (dort liegt es bereits) — plus das neue Electron-App-Menü (H6).

### A3 — Lösch-Parität über einen gemeinsamen Dialog (H3 / FR-007)

`MobileChatList` und `Sidebar` rendern **denselben** `AlertDialog` (eigene
Komponente `ConfirmDeleteChatDialog`), damit beide Listen exakt denselben Text
und dieselben Aktionen zeigen. Damit ist „irreversibel = geschützt" auf
beiden Plattformen strukturell garantiert statt zweier Implementierungen.

### A4 — Chat-Vorschau ohne Persistenz-Änderung (M6 / FR-014)

Eine Spalte `last_message_preview` in der SQLite-Chats-Tabelle wäre ein
Schema-Bruch (Spec 004 besitzt das Message-Store-Schema) und würde Klartext
außerhalb des verschlüsselten Stores nahelegen (Verfassung Art. III/IV).

Stattdessen: `AppContext` berechnet die Vorschau zur Laufzeit aus der
**verschlüsselt gespeicherten** letzten Nachricht (`getMessagesByChat(id, 1)`
liefert die neueste Nachricht), entschlüsselt sie im Speicher und hält sie in
`chatPreviews: Record<string, string>`. Kein Schema-Change, kein Klartext auf
der Platte, gleiche Aussage auf allen Storage-Backends.

### A5 — Touch-Ziele über die Button-Variante (M1 / FR-011)

`size="icon"` wird zu `size-11 md:size-9`: 44 px auf Touch-Layouts
(`< md`), 36 px ab `md` (Desktop ≥ 28 px gefordert). Kein Durchgriff über
hunderte Aufrufstellen nötig; die `size="icon"`-Aufrufer bekommen automatisch
die richtige Größe. Ausnahmen mit eigener Größe (Quick-Lock-FAB 56 px) nutzen
explizite Klassen.

### A6 — Tote Controls werden entfernt, nicht simuliert (H4 / FR-008)

Archiv-Swipe und „Als gelesen markieren" haben keine Backend-Funktion
(`onArchiveChat` wird nie übergeben, `markAsRead` existiert nicht im
Message-Store). Sie werden **entfernt** — statt Attrappen zu bauen, die nichts
tun. „Abmelden" wird **funktionsfähig**: `AppContext` erhält `logout()`
(Profil löschen, Schlüssel verwerfen, zurück zum Onboarding).

### A7 — Electron-Menü über einen schmalen IPC-Kanal (H6 / FR-010)

Neuer Kanal `menu:command` (Preload-Allowlist, Renderer lauscht via
`electronAPI.onMenuCommand`). Das Menü sendet **Befehlsnamen**
(`add-contact`, `share-contact`, `open-chats`, `lock-app`, `open-settings`,
`focus-search`, `new-chat`), keine UI-Zustände. Die Logik bleibt im
Renderer — der Main-Prozess kennt die App-Interna nicht.

### A8 — Kontrast-Regression per Skript (C1 / FR-001)

`app/scripts/contrast.mjs` parst `app/src/index.css`, berechnet WCAG-2.x-
Kontraste aller Token-Paare und bricht bei Verstoß mit Exit-Code 1 ab
(`npm run contrast` in `app/`). Der C1-Fix (`--destructive-foreground` dunkel)
und der Primär-Fix werden dadurch dauerhaft abgesichert (SC-001).

## Verfassungs-Checks

| Artikel | Prüfung | Ergebnis |
|---------|----------|----------|
| I — Kein Server | Rein lokaler UI-Code; keine neuen Endpunkte, keine Telemetrie | unberührt |
| II — Protokoll-Parität | Kein Wire-Code berührt; `packages/shared-i2p` unverändert | unberührt |
| III — Anonymität | Chat-Vorschau bleibt im Speicher (A4); keine neuen Logs mit Inhalten | eingehalten |
| IV — E2E-Verschlüsselung | Vorschau wird aus der verschlüsselten Nachricht abgeleitet, nie im Klartext persistiert | eingehalten |
| V — Eine Codebasis | Keine duplizierte Logik: Lösch-Dialog, Vorschau und Menü-Befehle sind je einmal implementiert | eingehalten |
| VI — Testbarkeit | SC-001 (Kontrast-Skript), SC-002 (Build-Gate), SC-003/SC-004 (manuell/Smoke), SC-005 (Geräte-Check) | eingehalten |
| VII — Wartbarkeit | Keine neue Abhängigkeit; Skript mit Node-Standardbibliothek | eingehalten |

## Risiken

| Risiko | Gegenmaßnahme |
|--------|---------------|
| Breakpoint-Vereinfachung ändert Desktop-Layout | Desktop-Sidebar bleibt ab `md` dauerhaft sichtbar; `minWidth: 800` ⇒ nur noch Desktop-Layout |
| Menü-Befehle erreichen den Renderer nicht (Preload-Allowlist) | Ein Kanal, Allowlist-Eintrag + Renderer-Listener; ohne Renderer bleibt das Menü stumm, stürzt aber nicht |
| Vorschau-Entschlüsselung kostet Zeit bei vielen Chats | Nur die **eine** neueste Nachricht je Chat, nur bei vorhandener Key-Pair; `getMessagesByChat(id, 1)` |
| Entfernte Swipe-Aktionen vermisst | „Archivieren"/„Als gelesen" haben nie funktioniert; Lösch bleibt per Swipe erreichbar (mit Bestätigung) |

## Nicht in diesem PR

- Light-Theme (bewusst entfernt, H7)
- Archivierungs-/Lesezeichen-Backend (die Funktionen existieren nicht)
- Persistiertes `lastMessagePreview` (A4)
- iOS-Build, SF Symbols, Redesign
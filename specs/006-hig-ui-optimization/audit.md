# Design Review: SecuChat Frontend (Desktop + Android)

**Artifact**: Quellcode auf Branch `003-interop-proof`, Head-Commit `b190f46` — `app/` (Capacitor/React/Tailwind v4/shadcn, Android + PWA) und `electron/` (Electron 45, Windows/Linux Desktop). Erstreview gegen `30650f6`; alle Befunde am 2026-12-26 gegen `b190f46` re-verifiziert (der Zwischenstand hat `--primary-foreground` bereits dunkel gesetzt — siehe C1).
**Review-Methode**: Apple Design Skill (dickwu/apple-design-skill), Code-Audit-Modus (`references/code-audit.md`), fünf Lenses. Nicht-SwiftUI-Stack, daher Vokabel-Übersetzung gemäß `references/cross-platform.md` (Electron = Desktop, Capacitor/WebView = Mobile).
**Verifizierung**: Kontrastwerte aus den Theme-Tokens in `app/src/index.css` berechnet (WCAG 2.x relative luminance, Stand 2026-12-26). Als *unverifiziert* markierte Punkte konnten ohne Ausführen der App nicht bestätigt werden.
**Zitierformat**: `hig-page.md › Überschrift` für Richtlinien, `pfad:zeile` für Code.

---

## Summary

SecuChat hat eine klare These — ein serverloser, sicherheitszentrierter Messenger in durchgängig dunklem Look mit Grün-Signalfarbe — und trägt sie mit einem eigenen Security-Vokabular (Verschlüsselungs-Badge, I2P-Status, Quick-Lock). Das Accessibility-Fundament ist auf dem richtigen Weg: der schwerste Kontrastbruch des Erstreviews (weißer Text auf Primärgrün, 1.98:1) wurde zwischen Erstreview (`30650f6`) und Re-Verifikation (`b190f46`) durch dunkle `--primary-foreground`-Tokens behoben. Verbleiben: weiße Schrift auf Rot mit 3.46:1, gesperrter Pinch-Zoom, ein leerer Hauptbereich im Fensterbereich 768–1023 px und ein Build-blockierender Syntaxfehler. Dazu kommt eine Tab-Leiste, die Aktionen statt Navigation anbietet. **Gesamtbewertung: Critical issues.** Das Design lässt sich durch einen Token-Fix, eine Zoom-Freigabe und zwei Layout-Änderungen auf „Needs work“ heben — ohne die Identität anzutasten.

---

## Critical

### C1 — Kontrast: Primärfall behoben, Restfall `--destructive-foreground` 3.46:1

- **Was**: Beim Erstreview (`30650f6`) war `--primary-foreground` hell (`hsl(220 20% 96%)`) auf Primärgrün — gemessen **1.98:1**; Sekundärtext auf aktiven Zeilen (`/70`) erreichte 1.57:1. Auf dem aktuellen Head ist der Token dunkel gesetzt (`app/src/index.css:14`): `hsl(220 20% 8%)` auf `#1cca5b` ergibt **8.55:1** ✓, `/70` erreicht **4.72:1** ✓ — der Fix ist korrekt und vollständig. Verbleibender Verstoß: `--destructive-foreground` ist weiterhin hell (`hsl(210 20% 96%)` ≈ `#f3f5f7`) auf `--destructive` (`hsl(0 84% 60%)` ≈ `#ef4343`, `app/src/index.css:21-22`) — gemessen **3.46:1** bei ~14 px Text. Betroffen: destruktive Buttons („Löschen“ im `AlertDialogAction`, `Sidebar.tsx:273`) und der Swipe-Delete-Button (`MobileChatList.tsx:324`, `bg-destructive text-destructive-foreground`).
- **Warum**: `accessibility.md › Vision`: Text bis 17 pt braucht 4.5:1 — 3.46:1 verfehlt das; `dark-mode.md › Dark Mode colors`: für eigene Farben 7:1 anstreben. Der behobene Primärfall zeigt das Muster: jedes Token-Paar messen, keines annehmen.
- **Fix**: `--destructive-foreground` dunkel setzen — `#101318` auf `#ef4343` ergibt **4.92:1** (berechnet, konsistent mit dem Primary-Fix). Alternative: `--destructive` auf `hsl(0 84% 44%)` ≈ `#ce1212` abdunkeln → weiße Schrift **5.17:1**. Beide Paare (primary + destructive) in das Kontrast-Skript aufnehmen, damit die Fixes gegen Regression abgesichert sind.

### C2 — Pinch-Zoom gesperrt: Text nicht vergrößerbar

- **Was**: `app/index.html:5` setzt `maximum-scale=1.0, user-scalable=no` im Viewport. Android-WebView wendet das an; Zoom auf Textinhalte ist blockiert.
- **Warum**: `accessibility.md › Vision`: „Support larger text sizes … enlarge text by at least 200 percent.“
- **Fix**: Viewport auf `width=device-width, initial-scale=1.0, viewport-fit=cover` reduzieren. Ob der System-Font-Scale von Android in der WebView greift, ist *unverifiziert* — auf dem Gerät prüfen (Einstellungen → Schriftgröße maximal, alle Screens durchgehen).

### C3 — Leerer Hauptbereich bei 768–1023 px Breite

- **Was**: Ohne aktiven Chat gilt: `MobileChatList` nur unter `lg` (`app/src/App.tsx:134`, `lg:hidden`), `ChatView` nur ab `lg` ohne aktiven Chat (`app/src/App.tsx:150`, `hidden lg:flex`), `MobileNav` nur unter `md` (`app/src/components/custom/MobileNav.tsx:45`). Im Bereich 768–1023 px ist der Hauptbereich **komplett leer**. Das Electron-Fenster hat `minWidth: 800` (`electron/src/main.ts:74`) — der Desktop-Nutzer, der das Fenster verkleinert, sieht genau diesen Zustand.
- **Warum**: `layout.md › Adaptability`: Layout folgt dem verfügbaren Raum, dieselben Funktionen in jeder Größe; „unusable on some sizes“ ist nach Bewertungsskala Critical.
- **Fix**: Chatliste bis `md` zeigen bzw. `ChatView` mit leerem Zustand ab `md` einblenden; Breakpoint-System auf eine Regel reduzieren (`md` als einzige Mobile/Desktop-Grenze für Nav + Liste).

### C4 — Build-Blocker: Syntaxfehler in ChatView

- **Was**: `app/src/components/custom/ChatView.tsx:50` lautet `const essageText, setMessageText] = useState('');` — das `[m` fehlt (Byte-geprüft gegen `refs/heads/003-interop-proof` auf `b190f46`). `messageText` wird an den Zeilen 152, 160–161, 571 und 578 referenziert. `tsc`/Vite schlagen fehl; die App ist auf diesem Branch nicht lauffähig.
- **Warum**: Vorbedingung jeder UI-Bewertung (Craft); kein Richtlinienverstoß, aber merge-blockierend.
- **Fix**: Zeile zu `const [messageText, setMessageText] = useState('');` reparieren; `npm run build` als Gate.

---

## Improvements

### H1 — Tab-Leiste bietet Aktionen statt Navigation (High)

- **Was**: `app/src/components/custom/MobileNav.tsx:36-38`: der „Kontakte“-Tab ruft `onAddContact()` (öffnet `ContactManager`), der „Einstellungen“-Tab öffnet einen Dialog. `App.tsx:162` übergibt zudem immer `activeTab="chats"`, daher sind `aria-current`/Aktivzustand für die anderen Tabs nie korrekt.
- **Warum**: `tab-bars.md › Best practices`: „Use a tab bar to support navigation, not to provide actions.“
- **Fix**: Chats und Kontakte als echte Top-Level-Bereiche navigieren (Kontakte-Liste als eigener Screen), Einstellungen hinter Icon in der Kopfzeile oder als Tab mit eigener Ansicht; `activeTab` je nach Bereich setzen.

### H2 — Lösch-Steuerung nur über Hover sichtbar (High)

- **Was**: `app/src/components/custom/Sidebar.tsx:237`: `opacity-0 group-hover:opacity-100` für den Delete-Button. Dieselbe `Sidebar` rendert auch im mobilen Sheet (`app/src/App.tsx:112`) — auf Android gibt es keinen Hover, die Kontrolle ist unsichtbar.
- **Warum**: `pointing-devices.md › Touch support for hidden controls` (zitiert in `references/code-audit.md`, Touch-Tabelle): essentielle Steuerlemente dürfen nicht nur per Hover erreichbar sein.
- **Fix**: Löschen über Swipe-Aktion (wie in `MobileChatList` vorhanden) oder über einen immer sichtbaren Overflow/Context-Menu-Eintrag anbieten; auf Desktop Hover zusätzlich belassen.

### H3 — Mobile Löschen ohne Bestätigung, ohne Undo (High)

- **Was**: Swipe-links → Löschen ruft direkt `onDeleteChat` (App.tsx:139-141 → `deleteChat`) auf (`app/src/components/custom/MobileChatList.tsx:215-218`, Buttons 322-328). Desktop fragt über `AlertDialog` mit Abbrechen/Zerstörer-Styling nach (`Sidebar.tsx:255-279`). Auf Mobile ist der komplette Chat samt Historie ohne Rückfrage weg.
- **Warum**: `feedback.md › Best practices`: bei unerwartetem, irreversiblem Datenverlust warnen; `modality.md › Best practices` (Bestätigung vor verlustbehaftetem Schließen).
- **Fix**: Gleiche `AlertDialog`-Bestätigung wie Desktop verwenden oder lokales Undo (Toast mit Rückgängig, 5 s) anbieten — eine der beiden Varianten auf beiden Plattformen, nicht differente Regeln.

### H4 — Tote Steuerlemente (High)

- **Was**: Drei sichtbare, wirkungslose Controls: „Archivieren“ im Swipe (App.tsx übergibt `onArchiveChat` nie; `MobileChatList.tsx:220-223` mit optional call), „Als gelesen markieren“ per Swipe rechts ist ein No-op-Kommentar (`App.tsx:142-145`), „Abmelden“ im Benutzermenü hat kein `onClick` (`app/src/components/custom/Header.tsx:167-170`).
- **Warum**: `feedback.md › Best practices`: „Show people when a command can’t be carried out“ — erst recht nicht anbieten, was nie ausgeführt wird.
- **Fix**: Logout-Handler ergänzen; Archivieren und „Als gelesen“ entweder funktionsfähig machen oder die Swipe-Aktionen und Buttons entfernen, bis Spec/Backend sie tragen.

### H5 — Quick-Lock-FAB kollidiert mit der Bottom-Nav (High)

- **Was**: FAB `fixed bottom-4 right-4 z-40` (`app/src/components/custom/QuickLockButton.tsx:24`) und `MobileNav` `fixed bottom-0 … h-16 … z-50` (`MobileNav.tsx:43-52`) sind gleichzeitig gemountet, wenn kein Chat aktiv ist (`App.tsx:158-164` + `App.tsx:185-189`). Die untere FAB-Hälfte liegt hinter der Leiste; Taps im rechten Drittel treffen den Einstellungen-Tab statt des Locks.
- **Warum**: `layout.md › Guides and safe areas` (überlappungsfreie Bedienflächen) plus Craft — zwei Steuerelemente auf demselben Punkt.
- **Fix**: FAB über der Nav positionieren (`bottom-20`) oder Lock als Icon in die MobileNav/Chatlisten-Kopfzeile integrieren.

### H6 — Desktop: kein App-Menü, keine Shortcuts, kein Kontextmenü (High)

- **Was**: `electron/src/main.ts` ruft nie `Menu.setApplicationMenu`, registriert keine Accelerators und behandelt kein `context-menu`-Event der `webContents`. Kein Befehl (Kontakt hinzufügen, Kontakt teilen, Sperren, Einstellungen) ist über die Menüleiste erreichbar; Rechtsklick in Textfeldern liefert kein Menü.
- **Warum**: `designing-for-macos.md › Best practices`: „Use the menu bar to give people easy access to all the commands“; `references/cross-platform.md › Desktop` listet Menüleiste, Standard-Shortcuts und Rechtsklick-Kontextmenüs als Electron-Konventionen.
- **Fix**: Rollenbasiertes Menü (Edit-Rolle für Zwischenablage) + App-Befehle (Datei: Kontakt importieren/exportieren; Ansicht: Sidebar umschalten; Hilfe), Standard-Shortcuts (Strg+N, Strg+F, Strg+L für Lock), Kontextmenü-Handler für Textfelder.

### H7 — „Helles Design“-Umschalter ohne Wirkung (High)

- **Was**: `Settings.tsx:82-93` bietet den Toggle an; `ThemeProvider.tsx` setzt `data-theme`/`.dark`, ist aber **nirgends gemountet** (kein Import außerhalb von `components/ThemeProvider.tsx`), und `app/src/index.css:6-35` definiert ausschließlich dunkle Tokens — kein `[data-theme='light']`-Block existiert. Der Umschalter ändert nichts.
- **Warum**: `dark-mode.md › Best practices`: „Avoid offering an app-specific appearance setting“ — und ein Control ohne Effekt bricht `feedback.md` (Ergebnis von Aktionen sichtbar machen).
- **Fix**: Entweder Toggle entfernen (empfohlen: dunkel als bewusster, produktgetriebener Look; `main.tsx:17` und `capacitor.config.ts:27-30` bleiben konsistent) oder Light-Token-Set vollständig ergänzen und dem Systemthema folgen (`prefers-color-scheme` + Electron `nativeTheme.shouldUseDarkColors`, `references/cross-platform.md › Tokens per framework`). Nicht zwischenbehalten.

### M1 — Touch-Ziele 36×36 px (Medium)

- **Was**: `size="icon"` ist `size-9` = 36×36 px (`app/src/components/ui/button.tsx:28`) — alle Header-Icons, Anhang/Senden-Buttons (`ChatView.tsx:542-547, 563-568, 578-584`) bleiben darunter.
- **Warum**: `accessibility.md › Mobility`: iOS-Default 44×44 pt, Minimum 28×28 pt; macOS-Default 28×28 pt. 36 px ist über dem Minimum, aber unter dem Mobile-Default.
- **Fix**: Auf Touch (`md:`-Grenze) Icon-Buttons auf `size-11` (44 px) heben, Desktop bei `size-9` lassen; Abstände zwischen benachbarten Icon-Buttons ≥ 8 px.

### M2 — „Gelesen“ nur über Farbe kodiert (Medium)

- **Was**: Zustand `delivered` vs. `read` unterscheidet sich nur in der Icon-Farbe: `CheckCheck` grau (`text-muted-foreground`, `ChatView.tsx:236`) vs. blau (`text-blue-500`, `ChatView.tsx:238`), Icongröße 12 px (`h-3 w-3`).
- **Warum**: `accessibility.md › Vision` (Kontrast) und Lens-1-Regel: nichts ausschließlich über Farbe vermitteln.
- **Fix**: Eindeutige Form für „gelesen“ (z. B. gefüllter Doppel-Haken oder „Gelesen“-Textlabel — `status.read` existiert bereits in den Locales, Zeilen 249-255) und Icongröße ≥ 14 px.

### M3 — Chat-Eingabe einzeilig (Medium)

- **Was**: `Input` statt mehrzeiliger `Textarea` (`ChatView.tsx:569`); lange Nachrichten und Umbrüche sind nicht sichtbar.
- **Warum**: `text-fields.md › Best practices`: „To let people input larger amounts of text, use a text view instead.“
- **Fix**: Auto-growable `Textarea` (1–6 Zeilen) mit Enter = senden, Shift+Enter = Umbruch.

### M4 — Sidebar-Fuß trägt kritische Aktionen (Medium)

- **Was**: Einstellungen-Button und Account-Block liegen am unteren Rand (`Sidebar.tsx:282-308`).
- **Warum**: `sidebars.md › Desktop (macOS)`: „Avoid putting critical information or actions at the bottom of a sidebar.“
- **Fix**: Account in die Sidebar-Kopfzeile, Einstellungen über das Benutzermenü (bereits vorhanden, `Header.tsx:155-158`) + App-Menü (H6).

### M5 — Keine Reduced-Motion-/Reduce-Transparency-Zweige (Medium)

- **Was**: `backdrop-blur-lg` auf Nav/Headern (`MobileNav.tsx:44`), `animate-spin`/`animate-fade-in`/`animate-pulse` (`index.css:147-163`, Typing-Indikator in `ChatView.tsx`) ohne `prefers-reduced-motion`/`prefers-reduced-transparency`-Fallbacks.
- **Warum**: `motion.md › Best practices`: „Make motion optional“; `accessibility.md` (Motion/Motor).
- **Fix**: Globale `@media (prefers-reduced-motion: reduce)`-Regel (Animationen auf 0.01 ms), Blur-Fallback auf opake Fläche (`--bg-elevated`-Muster aus `references/tokens.md`).

### M6 — Chatliste zeigt Anwesenheit statt Nachrichten (Medium)

- **Was**: Zweite Zeile jeder Chatzeile ist immer „Online“/„Offline“ (`Sidebar.tsx:219-220`, `MobileChatList.tsx:394-396`) — redundant und ohne Informationsgewinn; die letzte Nachricht fehlt als Vorschau.
- **Warum**: `lists-and-tables.md › Content`: kurz, scanbar, informativ; Lens 5 (Schreibarbeit).
- **Fix**: Letzte Nachricht (entschlüsselt, gekürzt) als Vorschau, Anwesenheit nur als Punkt am Avatar (bereits vorhanden, `Sidebar.tsx:201-207`).

### L1 — i18n-Lücken (Low)

- **Was**: `aria-label="App sperren"` hartkodiert (`QuickLockButton.tsx:25, 37`), `aria-label="Back"` englisch (`MobileNav.tsx:141`) — neben vollständigen de/en-Katalogen (`app/src/i18n.ts:12-14`).
- **Warum**: `writing.md` (Konsistenz der Stimme).
- **Fix**: `t('header.lock')` bzw. `t('common.back')` verwenden.

### L2 — Doppeltes `hsl()` macht Token-Binding ungültig (Low)

- **Was**: `.scrollbar-dark` und `::selection` wickeln bereits vollständige `hsl()`-Werte erneut in `hsl()` (`index.css:133, 138, 143, 171, 183`) → ungültiger CSS-Wert, Scrollbar/Selection fallen auf Browserdefaults.
- **Warum**: Craft (`design-principles.md › Craft`).
- **Fix**: `var(--muted)` direkt verwenden oder Tokens als Rohwerte führen.

### L3 — Markenname uneinheitlich (Low)

- **Was**: „SecureChat“ (`app/index.html:29`, `Header.tsx:94`) vs. „SecuChat“ (`app/capacitor.config.ts:5`, `electron/src/main.ts:76`, README).
- **Warum**: `branding.md` (Konsistenz), Lens 5.
- **Fix**: „SecuChat“ als einheitliche Schreibweise (Repo-Name, Capacitor, Electron).

### L4 — Unread-Badge ohne Zahl in der Nav (Low)

- **Was**: 10 px-Punkt statt Zähler (`MobileNav.tsx:68-70`), während die Liste Zähler-Badges zeigt.
- **Warum**: `tab-bars.md › Best practices`: Badge „containing a number“.
- **Fix**: Summe der ungelesenen Nachrichten als Badge-Zahl.

### L5 — Splash fix 2 s (Low)

- **Was**: `launchShowDuration: 2000` (`app/capacitor.config.ts:23-26`).
- **Warum**: `onboarding.md › Additional content`: Splash nur so lange wie nötig.
- **Fix**: Auf App-ready verkürzen (`launchAutoHide`).

*(Als nicht verifiziert markiert: Verhalten des System-Font-Scales in der Android-WebView (C2), Pull-to-refresh mit passiven Touch-Listenern in React 18 (`MobileChatList.tsx:109`), die Klasse `touch-target`, die in `index.css` nicht definiert ist (`MobileChatList.tsx:299, 317, 324, 337` — tot, aber folgenlos, weil `min-h-[72px]` die Zeilengröße trägt).)*

---

## Craft notes

- **Point of view**: Ja — die Security-Identität (Lock/Unlock als Kernhandlung, Verschlüsselungs-Status in der Kopfzeile, Quick-Lock als First-class-Control) ist das Eine, woran man SecuChat erinnert wird. Der durchgängig dunkle Look mit Signal-Grün ist eine produktbegründete Entscheidung, kein Template; sie verdient eine konsequente Umsetzung statt des halben Light-Toggles (H7).
- **Typografie**: Nur Standard-Sizes (`text-sm`/`text-xs`) — die Nachricht selbst läuft in 14 px (`ChatView.tsx:454`), unter Apples Body-Default 17 pt für Mobile (`typography.md › Ensuring legibility`). Ein Aufschlag für Nachrichteninhalt (16 px) würde Lesbarkeit und Hierarchie erhöhen; Crypto-Werte konsequent in `font-mono-crypto` (vorhanden, gut).
- **Struktur kodiert Information**: Der Statuspunkt (grün/gelb/rot, `Header.tsx:45-71`) trägt Zustand primär über Farbe; das Label wird auf kleinen Screens ausgeblendet (`hidden sm:inline`). ARIA-Labels sind da, aber visuell bleibt Farbe allein — gleiche Lösung wie M2: Punkt + Kurzwort.
- **Weniger ist mehr**: Der „Entferne ein Accessoire“-Test fällt auf die doppelte Präsenz-Textzeile (M6) und den toten Archiv-Swipe (H4) — beide weg, kein Verlust.

## What works

Diese Muster halten und sollten die nächste Iteration überleben:

- **ARIA-Disziplin**: `role="dialog"`, `aria-modal`, `aria-labelledby` am Lock (`FullScreenLock.tsx:46-48`), `role="alert"` für Fehler (`FullScreenLock.tsx:72`), `aria-current` auf Tabs/Zeilen, `aria-label` auf fast jedem Icon-Button.
- **Sichere Passphrase-Eingabe**: `type="password"`, nie vorbefüllt, Enter-Submit (`FullScreenLock.tsx:61-70`) — entspricht `entering-data.md › Best practices` („Never prepopulate a password field“).
- **Zerstörerische Aktionen mit Abbrechen** auf Desktop (`Sidebar.tsx:255-279`), Toast statt Alert für Erfolg (`Sidebar.tsx:270`).
- **Ladezustände**: `MessageSkeleton` statt Spinner-Wüste; deterministischer Fortschritt beim File-Transfer.
- **Safe-Area-Fundament auf Android**: `StatusBar.setOverlaysWebView(false)` (`app/src/main.tsx:31`), `env(safe-area-inset-*)` an Sheet/Nav/Lock — sauberer als Pixel-Workarounds.
- **Fokus-Sichtbarkeit global**: `*:focus-visible` mit Ring (`index.css:188-190`) — Desktop-Tastaturbedienung hat ein Fundament.
- **Empty States mit Erklärtext** (`Sidebar.tsx:176-180`, `MobileChatList.tsx:230-238`) — nur der handlungsleitende Button fehlt.

## Platform notes

- **Android (Capacitor)**: Bottom-Nav, Sheets und Swipe-Aktionen sind die richtige Mobile-Grammatik; sie folgen aber nicht konsequent den oben genannten Regeln (H1, H3, H5). Der Sheet-Close-Button ist auf Android gezielt versteckt (`App.tsx:112`, `[&>button]:hidden`) — Abschließen bleibt dann nur das Overlay-Tap; ein explizites Schließen wäre modality-konformer (`modality.md › Best practices`: „Always give people an obvious way to dismiss“).
- **Desktop (Electron)**: Fenstergröße/resizable passen (1200×800, min 800×600, `main.ts:72-75`), aber ohne App-Menü/Shortcuts/Kontextmenü (H6) bleibt die Plattform unter genutzt. `nativeTheme` wird nicht beobachtet — bei H7-Fix miterledigen.
- **Framework-Übersetzung**: Apple-Vokabel → hier: Tab bar = `MobileNav` (custom bottom nav), Sidebar = custom `w-80`-Pane, Sheets/Dialogs = Radix `Sheet`/`Dialog`, Dynamic Type = System-Font-Scale/Pinch-Zoom (C2), SF Symbols = Lucide (konsistent gewichtet, gut).
- **iPhone Duo / iOS**: Nicht Teil dieses Audits (App liefert Android + Windows/Linux); die Viewport- und Kontrast-Fixes (C1, C2) sind dennoch Vorbedingungen für eine spätere iOS-Lieferung.

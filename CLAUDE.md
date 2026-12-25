SecuChat — Privacy-focused messaging with PGP encryption and I2P routing.

## Spec-Kit (Spec-Driven Development)

Features werden **vor** dem Code spezifiziert. Für jede Änderung:
1. Spec lesen: `specs/NNN-name/spec.md` (User Stories, Akzeptanzkriterien = Quelle der Wahrheit)
2. Verfassung prüfen: `.specify/memory/constitution.md` — insbesondere **Artikel II (Protokoll-Parität)**: Wire-Code nur EINMAL in `packages/shared-i2p`, SAM v3.1 auf beiden Plattformen, kein neuer I2CP-Code.
3. Aufgaben: `specs/NNN-name/tasks.md` (T001…, `[P]` = parallelisierbar, pro User Story ein Checkpoint).

Vorlagen: `.specify/templates/`. Aktuelle Planung: `ROADMAP.md`.

## Commands

```bash
cd app && npm run dev       # Dev server (Vite)
cd app && npm run build     # Type-check + production build
cd app && npm run lint      # ESLint
cd app && npx tsc --noEmit  # Type-check only

cd electron && npm run build  # tsc (main)
cd electron && npm run dev    # tsc + electron dist/main.js

cd sam-proxy && npm start   # WebSocket proxy on port 7657 → SAM TCP 7656 (nur Web/PWA-Fallback)
```

## I2P-Konnektivität (Stand main, Dez 2026 — Migration zu Spec 001 läuft)

- **Android**: natives Capacitor-Plugin „SAM“ (`app/src/services/samNative.ts`, `i2pPlugin.ts`) — SAM v3.1 via TCP 7656. Retry-Backoff 2/5/10/20/30 s bei `INVALID_ID` / `CANT_REACH_PEER` / `LeaseSet not found`. `publishLeaseSet()` nötig, weil i2pd die LeaseSet erst beim ersten STREAM CONNECT published. Java I2P: I2CP-Toggle unter Settings → Advanced aktivieren.
- **Desktop**: eigene I2CP-Implementierung (`electron/src/i2p/i2cp-protocol.ts`, `i2cp-protobuf.ts`, `i2cp-session-creator.ts`, `i2cp-socket-manager.ts`, `streaming-protocol.ts`) zu Java-I2P-Router. Boot-Wartezeit 30–60 s bis I2CP lauscht (`isI2pAvailable()` 5× Backoff 0/3/7/15/30 s). **Wird nach Spec 001 durch `packages/shared-i2p` (SAM) ersetzt und entfernt.**
- **Web/PWA**: WebSocket-Fallback über `sam-proxy` (7657 → 7656).

## Android (Capacitor)

Build: `cd app && npx cap sync android && cd android && ./gradlew assembleDebug`

## Platform Detection

Two independent systems — **both** check Capacitor first, Electron second:
- `services/platform.ts` (platformService) — general platform info
- `services/storage/platform.ts` — selects storage provider (capacitor/electron/browser)

`window.electronAPI` does NOT exist on Android. Capacitor is detected via `@capacitor/core`.

## Contact Exchange

- **Animated QR**: multi-frame encoding with PGP key, rendered via `toDataURL` + `<img>` (not `toCanvas`)
- **File export**: full v2 format with PGP key
- **Static QR**: compact v2 without PGP key

## Agent Context

Project wiki (droid-wiki): `wiki/` directory in this repo.
Load project-specific context via memory-manager droid:
```
obsidian read file="GitHub-Projekte/SecuChat/droid-wiki/overview/index" vault="Business"
```
Full vault wiki: `~/Dokumente/Business/GitHub-Projekte/SecuChat/droid-wiki/`

# SecuChat — Roadmap zur Zielgeraden

Stand: 2026-12-25 · Verwaltung über Spec-Kit (`specs/`), bindende Verfassung: `.specify/memory/constitution.md`

## Ausgangslage (Befund, Dezember 2026)

Android spricht **SAM** (`app/src/services/samNative.ts`, `i2pSam.ts`, natives Capacitor-Plugin „SAM") über TCP 7656; Desktop (Electron) implementiert **I2CP** vollständig selbst (`electron/src/i2p/i2cp-protocol.ts`, `i2cp-protobuf.ts`, `i2cp-session-creator.ts`, `i2cp-socket-manager.ts`, `streaming-protocol.ts`). Zwei parallele Protokoll-Stacks, null geteilter Code — das historische Interop-Problem ist strukturell: jede Protokolländerung muss doppelt korrekt sein.

Dazu:
- 22 offene PRs, davon 19 veraltete Dependabot-Bumps (Aug/Sep 2026)
- Namens-/Versionsdrift: `app/package.json` heißt `my-app`; vitest 2 (electron) vs. vitest 4 (app); Electron 42 vs. verfügbare 43.x
- Legacy-Reste: `securechat-desktop/` (nur noch 3 Dateien, nicht referenziert), `sam-proxy/lhc3–15.mjs` (Scratch-Skripte)

## Zielbild

Beide Plattformen sprechen SAM v3.1 über **ein** gemeinsames TypeScript-Modul (`packages/shared-i2p`) mit plattformspezifischen Socket-Adaptern. Android nutzt eine externe Router-App (I2P-Android ≥ 2.14 oder i2pd-android ≥ 3.0, SAM aktiviert), Desktop bündelt i2pd weiterhin. Interop ist CI-nachweisbar (zwei Router auf localhost).

## Sprints

| Sprint | Feature | Inhalt | Spec |
|--------|---------|--------|------|
| 0 (erledigt) | Bootstrap | Spec-Kit-Verfassung, Templates, Specs 001–005, Repo-Cleanup | `feat/spec-kit-bootstrap`, `chore/repo-cleanup-2026-12` |
| 1 | Monorepo & Modernisierung | pnpm-Workspaces, gemeinsame tsconfig/ESLint, vitest vereinheitlichen, Dependabot gruppiert, Legacy archivieren | `specs/002-monorepo-modernization` |
| 2 | Interop-Nachweis | CI-Job mit zwei i2pd-Routern auf localhost tauscht eine verschlüsselte Nachricht aus | `specs/003-interop-proof` |
| 3 | Unified I2P-Schicht | `packages/shared-i2p` (SAM v3.1), Node-Adapter (Electron), Capacitor-Adapter (Android), Reconnect + Outbox | `specs/001-unified-i2p-connectivity` |
| 4 | Geteilte Krypto & Persistenz | `packages/shared-crypto`, ein SQLite-Schema für beide Plattformen | `specs/004-shared-crypto-and-message-store` |
| 5 | Router-Onboarding | Setup-Guide + Health-UI (Router offline / SAM aus / Tunnel bauen / online) | `specs/005-router-onboarding` |
| Zielgerade | v2.0 | Android↔Windows-Nachrichtenaustausch nachweisbar, Release final | — |

## Reihenfolge & Begründung

**002 vor 001**: Die geteilte Schicht soll im Ziel-Layout entstehen, nicht in Alt-Ordner. **003 früh**: Der Nachweis ist der Messnabel — er scheitert schnell und sichtbar, wenn sich Plattformen auseinanderentwickeln.

## Erfolgskriterium „Zielgerade erreicht“

1. Zwei Geräte (Android + Windows) tauschen kontaktübergreifend Nachrichten inkl. Acks aus.
2. CI grün inklusive Interop-Job (zwei Router, eine Nachricht, ein Ack).
3. Keine doppelte Protokoll-Implementierung mehr im Code (Verfassung, Artikel II).
4. Keine Dependabot-Schulden: gruppierte wöchentliche PRs, maximal 5 offen pro Ökosystem.

# docs/archive — Aufräum-Log & Verzeichnis der Altlasten

Stand: 2026-12-25 (Repo-Cleanup, Branch `chore/repo-cleanup-2026-12`, Begleit-PR zu `feat/spec-kit-bootstrap` #227).

Grundsatz: `main` enthält nur aktiven Code + aktuelle Doku. Nichts geht verloren — Git-Historie behält alles, `git log --follow` funktioniert.

## In diesem Branch erledigt

- **`securechat-desktop/` gelöscht** (README.md, electron-builder.json, index.html): bestand nur noch aus 3 Dateien, wird weder von `build.sh`, `build.ps1` noch von `.github/workflows/unified-ci.yml` referenziert. Verweise existieren nur in Wiki-/Plan-Doku (dort als Legacy zu markieren, siehe unten).
- **`.github/dependabot.yml` gruppiert**: wöchentlich montags, `minor+patch` als Gruppen-PR, Majors separat, Limit 5 pro Ökosystem. Ersetzt die Einzel-PR-Konfiguration, die zum Stau von 19 offenen Dependabot-PRs geführt hat.

## Zum Verschieben nach `docs/archive/` (Task in specs/002, nach Merge)

| Quelle | Was | Hinweis |
|---|---|---|
| `plan/` (5 Dateien: BUGPLAN, DISTRIBUTION_PLAN, ELECTRON_PROGRESS, INTEGRATION_PLAN, PROJEKT_DOKUMENTATION) | historische Planungsdokumente vor/der Electron-Phase | Referenz für Specs prüfen, dann `git mv` |
| `sam-proxy/lhc3.mjs … lhc15.mjs`, `headless-listen.mjs` | Scratch-/Testskripte der Linux-Headless-Phase | **`sam-proxy` selbst bleibt** — es ist der Web/PWA-Fallback (WebSocket 7657→7656, siehe CLAUDE.md) |
| `docs/CLAUDE_PROMPT.md`, `docs/CHANGELOG_I2P_FIXES.md` | alte KI-/Fix-Historie | nach Prüfung archivieren oder in thematische Doku überführen |
| `docs/testing/2026-08-07-i2cp-e2e.md`, `docs/superpowers/` | einmalige Test-/Design-Notizen | nach der I2CP-Entfernung (Spec 001, T050) archivieren |

## Bewusst NICHT angetastet

- **`.agent/`, `.memory/`** — Workspace-Artefakte des memory-manager droid (von CLAUDE.md referenziert).
- **`wiki/`** — aktive Doku (13 Seiten), von CLAUDE.md eingebunden. Nur die Legacy-Verweise auf `securechat-desktop` dort nachziehen.
- **`sam-proxy/i2cp-client/`** — vor der 001-Migration prüfen: als Referenz brauchbar? Dann erst danach entscheiden.

## Veraltete Dependabot-PRs (geschlossen 2026-12-25)

19 Dependabot-PRs (Aug/Sep 2026) wurden geschlossen: veraltet, überlappend, abgelöst durch die gruppierte Konfiguration oben. Liste mit Begründung im Tracking-Issue „Repo-Cleanup 2026-12“. Nicht angetastet: **#106** (UI-Fix), **#207** (konsolidierte Patches), **#223** (IdentityStore-Migration) — echte Arbeits-PRs, unabhängig bewerten/mergen.

## Offene Dependabot-Bumps, die Inhalte wiedereinbringen

Die geschlossenen Bumps sind nicht verloren: die gruppierte Konfiguration erzeugt frische, deduplizierte PRs mit denselben Updates. Für den manuellen Voll-Sweep siehe specs/002 (npm-check-updates).

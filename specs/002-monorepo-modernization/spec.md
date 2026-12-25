# Feature Specification: Monorepo-Modernisierung & Aufräumen

**Feature Branch**: `002-monorepo-modernization` | **Created**: 2026-12-25 | **Status**: Draft

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Ein Befehl für alles (P1)

Als Entwickler möchte ich `pnpm i && pnpm turbo test lint build` von der Repo-Wurzel aus laufen lassen, damit kein Baustein vergessen wird.

**Acceptance Scenarios**:

1. **Given** frischer Clone, **When** `corepack pnpm i && pnpm turbo test lint build` läuft, **Then** alles grün (app, electron, packages/*).
2. **Given** `pnpm-workspace.yaml`, **When** `packages/shared-i2p` aus `app`/`electron` importiert wird, **Then** Auflösung via `workspace:*`.

### User Story 2 - Zähmung der Dependency-Updates (P2)

Als Maintainer möchte ich gruppierte wöchentliche Dependabot-PRs (max. 5 offen pro Ökosystem), damit keine 20-stellige Stau-Liste entsteht.

**Acceptance Scenarios**:

1. **Given** neue `.github/dependabot.yml` mit `groups`, **When** der Wochenlauf startet, **Then** max. ein gruppierter PR pro Ökosystem plus separater Majors-PR.
2. **Given** manuelle `npm-check-updates`-Sweep pro Workspace, **When** er gemerged ist, **Then** basieren neue Dependabot-PRs auf aktuellen Baselines.

### User Story 3 - Einheitliche Toolchain (P2)

**Acceptance Scenarios**:

1. **Given** gemeinsame `tsconfig.base.json` (strict, noUncheckedIndexedAccess), **When** `pnpm turbo lint` läuft, **Then** ESLint 10 flat config + Prettier 3 über alle Workspaces einheitlich.
2. **Given** vitest-Projects-Setup, **When** Tests laufen, **Then** eine einzige vitest-Major-Version (5.x) über alle Pakete.
3. **Given** Legacy-Ordner, **When** Cleanup gemerged ist, **Then** enthält main kein `securechat-desktop/` mehr; `plan/`-Dokumente liegen in `docs/archive/plan/`; Scratch-Dateien (`sam-proxy/lhc*.mjs`, `headless-listen.mjs`) sind archiviert; `sam-proxy` selbst bleibt (Web/PWA-Fallback).

### Edge Cases

- `app/package.json` heißt `my-app` → Umbenennung zu `secuchat-app` (Grep nach externen Referenzen vorher).
- CI erwartet alte Pfade → unified-ci.yml parallel anpassen, sonst rotes main.
- Release-Versionierung: weiter auto-bump auf ein Root-`package.json`; changesets erst bei npm-Publikation.

## Requirements *(mandatory)*

- **FR-001**: pnpm 12 workspaces + Turborepo 2 (`pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.ts`, `.prettierrc`).
- **FR-002**: Ziel-Layout `apps/app/`, `apps/electron/`, `packages/shared-i2p/`, `packages/shared-crypto/` (Move via `git mv` inkl. Historie).
- **FR-003**: vitest 5 einheitlich (`projects`-Modus), TS-Strict-Baseline, ESLint 10 + Prettier 3 zentral.
- **FR-004**: `.github/dependabot.yml` gruppiert (minor+patch als Gruppe, Majors separat, Limit 5, wöchentlich montags) — bereits in `chore/repo-cleanup-2026-12` vorbereitet.
- **FR-005**: Legacy-Archiv nach `docs/archive/` (plan/, sam-proxy-Scratch, docs/CLAUDE_PROMPT.md, docs/CHANGELOG_I2P_FIXES.md nach Prüfung).
- **FR-006**: Ein CI-Matrix-Workflow: lint-test / desktop (win+linux) / android / interop-i2p.

## Success Criteria *(mandatory)*

- **SC-001**: Ein Befehl von der Wurzel grün; CI-Matrix deckt beide Zielplattformen ab.
- **SC-002**: Kein veralteter Dependabot-Stau mehr (0 geschlossene-because-obsolete-PRs danach, ≤ 5 offen).
- **SC-003**: main enthält keine Legacy-Ordner mehr; alles_findbar in `docs/archive/` bzw. Git-Historie.

## Assumptions

- Moves mit `git mv` bewahren Blame-Historie; `git log --follow` bleibt nutzbar.
- `sam-proxy/i2cp-client` wird vor dem Archivieren geprüft: brauchbar als Referenz für die 001-Migration?

## Out of Scope

iOS-Support; npm-Publikation der `@securechat/*`-Pakete; changesets-Migration; Auflösung der PRs #106/#207/#223 (echte Arbeits-PRs, unabhängig mergen).

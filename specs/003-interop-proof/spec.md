# Feature Specification: Cross-Platform-Interop-Nachweis

**Feature Branch**: `003-interop-proof` | **Created**: 2026-12-25 | **Status**: Draft

## Problem

Der historische Blocker — Android↔Windows-Sprachgleichheit — war nie reproduzierbar nachweisbar. Ohne automatisierten Nachweis driftet die Plattformimplementierung wieder auseinander.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Interop als CI-Gate (P1)

Als Maintainer möchte ich einen CI-Job mit zwei i2pd-Routern auf localhost, der eine verschlüsselte Nachricht austauscht, damit Regressions die Release-Pipeline stoppen.

**Acceptance Scenarios**:

1. **Given** CI-Runner mit installiertem i2pd, **When** zwei Router mit getrennten Datadir und SAM-Ports 7656/7657 booten, **Then** erreichen beide Sessions `RESULT=OK`.
2. **Given** zwei `shared-i2p`-Clients (Node-Adapter + In-Memory-Adapter), **When** Client A einen OpenPGP-verschlüsselten NDJSON-`msg` sendet, **Then** entschlüsselt B und antwortet mit `ack` gleicher `id` in < 10 s.
3. **Given** derselbe Test mit vertauschtem Adapter, **Then** identisches Ergebnis.

### User Story 2 - Manueller Geräte-Nachweis dokumentiert (P2)

**Acceptance Scenarios**:

1. **Given** `docs/interop-checklist.md`, **Then** dokumentiert den einmaligen Android-Gerät↔Windows-Smoke-Test (Kontakt-Austausch, Nachricht, Ack, beide Richtungen) mit Datum und Protokollversion.

## Requirements

- **FR-001**: Workflow-Job `interop-i2p` in `unified-ci.yml` (ubuntu, `apt-get install i2pd`, zwei Router, Ports 7656/7657, Health-Wait ≤ 90 s).
- **FR-002**: `scripts/interop-e2e.mjs` als wiederverwendbares Skript (lokal + CI identisch).
- **FR-003**: `docs/interop-checklist.md` mit Signaturspalte (wer/wann hat manuell verifiziert).

## Success Criteria

- **SC-001**: Interop-Job läuft auf jedem PR und blockiert Merge bei Fehlschlag.
- **SC-002**: Gesamte Job-Laufzeit < 10 min (Router-Boot inklusive).

## Out of Scope

Automatisierte Tests im echten I2P-Netz (nur localhost); Floodfill-/Infra-Router; iOS.

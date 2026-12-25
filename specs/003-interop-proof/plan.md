# Implementation Plan: Cross-Platform-Interop-Nachweis

**Branch**: `003-interop-proof` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)
**Basis**: `001-unified-i2p-connectivity`

## Summary

Ein CI-Job (`interop-i2p`) plus ein wiederverwendbares Skript beweisen, dass
zwei Client-Implementierungen desselben SAM-v3.1-Stacks auf localhost eine
Nachricht inkl. Ack austauschen — und dass zwei echte i2pd-Router dem
Client mit `RESULT=OK` antworten. Dazu eine Checkliste für den einmaligen
manuellen Geräte-Test (Android ↔ Windows).

Der Nachweis ersetzt die historische Behauptung „Android und Windows sind
sprachgleich" durch eine reproduzierbare, maschinenlesbare Assertion
(`RESULT=OK`, Exit-Code).

## Technical Context

**Language/Version**: Node ≥ 20 (Skript), TypeScript 5.9 (Paket), vitest 5.1
**Primary Dependencies**: `packages/shared-i2p` (SAM-v3.1-Client, Wire-Suite),
`tsx` (TS-Auflösung `.js` → `.ts`), `i2pd` (CI-Router)
**Target Platform**: ubuntu-latest (CI), Windows/macOS/Linux (lokal)
**Performance Goals**: kompletter Job < 10 min (SC-002), Ack-Roundtrip < 10 s (SC-002)

## Constitution Check

| Artikel | Status | Notiz |
|---------|--------|-------|
| I Kein Server | ✅ | nur lokale Router + localhost |
| II Protokoll-Parität | ✅ | der Job vergleicht zwei Implementierungen direkt |
| III Anonymität | ✅ | Logs nur b32-/ID-Präfixe, nie Payloads |
| IV E2E | ✅ | Payload ist OpenPGP-armored; echte Krypto bleibt App-Layer (Spec 004) |
| V Eine Codebasis | ✅ | Skript nutzt `packages/shared-i2p`, keine zweite Protokoll-Implementierung |
| VI Interop-Nachweis | ✅ | genau dieser Nachweis |
| VII Wartbarkeit | ✅ | ein Skript für lokal und CI (FR-002) |

## Project Structure

```text
specs/003-interop-proof/
├── spec.md
├── plan.md
└── tasks.md

.github/workflows/unified-ci.yml   # Job interop-i2p + Trigger-Branches
scripts/interop-e2e.mjs            # Mock- und Router-Modus (FR-002)
docs/interop-checklist.md          # manueller Geräte-Nachweis (FR-003)
```

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Der Interop-CI-Gate nutzt den Mock-Router statt zweier echter Router für den msg→ack-Nachweis | Zwei echte i2pd auf localhost sind nur über das **echte I2P-Netz** miteinander verbunden (Tunnel 1–10 min, flaky) — das widerspricht Spec 003 („Out of Scope: echtes I2P-Netz") und SC-002 (< 10 min Job) | Echter Router-Tunnel bleibt als `--mode real --phase interop` lokal nutzbar (Szenario 3) |
| `packages/shared-i2p/test/mock-router.ts` wird vom CI-Skript importiert | Der Mock-SAM-Router ist die einzige Router-Implementierung im Repo, die zwei Clients auf localhost verdrahten kann | Ein zweiter Router-Double im Skript wäre eine zweite Protokoll-Implementierung (Art. V) |

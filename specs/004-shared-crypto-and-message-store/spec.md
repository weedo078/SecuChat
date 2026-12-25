# Feature Specification: Geteilte Krypto- & Nachrichtenpersistenz-Schicht

**Feature Branch**: `004-shared-crypto-and-message-store` | **Created**: 2026-12-25 | **Status**: Draft

## Problem

OpenPGP-Logik lebt nur in `app/`; Electron nutzt zusätzlich `@noble/ed25519`/`@noble/hashes` und ownes better-sqlite3 — zwei Persistenz- und Krypto-Pfade mit Schema-Drift-Risiko.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Ein Krypto-Modul (P1)

Als Nutzer möchte ich, dass dieselben Kontaktschlüssel/Nachrichtformate auf beiden Geräten gelten, damit Konversationen portabel sind.

**Acceptance Scenarios**:

1. **Given** ein Keypair, **When** für einen Kontakt verschlüsselt wird, **Then** ist das Output-Format `{"v":1,"type":"msg"}`-kompatibel (OpenPGP-armored, curve25519).
2. **Given** identischer Schlüsselexport, **Then** entschlüsseln beide Plattformen dieselbe Historie.

### User Story 2 - Ein Persistenz-Schema (P1)

**Acceptance Scenarios**:

1. **Given** gesendete Nachricht, **When** Ack eintrifft, **Then** markiert der Store delivered (state machine aus Spec 001).
2. **Given** Schema-Migration v1→v2, **Then** kein Nachrichtenverlust (Migrations-Tests).

## Requirements

- **FR-001**: `packages/shared-crypto` um `openpgp` ^6.3 (Keygen curve25519, sign+encrypt, armor), reine Funktionen, keine Plattform-APIs.
- **FR-002**: Ein geteiltes Schema + Migrationen; Implementierung adapterweise: better-sqlite3 (Electron) / Capacitor SQLite (Android).
- **FR-003**: Schlüssel weiterhin passphrasengeschützt (AES-GCM + PBKDF2, wie heute).

## Success Criteria

- **SC-001**: Krypto-Testsuite läuft plattformneutral (Node + JSDOM) identisch grün.
- **SC-002**: Migration ohne Datenverlust nachweisbar (Fixture-basierte Tests).

## Out of Scope

Multi-Device-Sync; Key-Rotation-Protokoll; Anhänge > 1 MB (Achtung: README sagt 50 MB — Grenze in Spec 005/UX klären).

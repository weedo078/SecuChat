# Feature Specification: Router-Onboarding & Health-UI

**Feature Branch**: `005-router-onboarding` | **Created**: 2026-12-25 | **Status**: Draft

## Problem

Mit der Architektur aus Spec 001 (externer Router auf Android) entsteht eine neue Nutzerhürde: Router-App installieren und SAM aktivieren. Scheitert das, wirkt SecuChat kaputt. Desktop startet gebündeltes i2pd mit 30–60 s Boot-Zeit — dieser Zustand ist heute unsichtbar.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Geführtes Android-Onboarding (P1)

Als neuer Android-Nutzer möchte ich eine Schritt-für-Schritt-Anleitung, damit ich die richtige Router-App installiere und SAM aktiviere.

**Acceptance Scenarios**:

1. **Given** kein TCP-Connect zu 127.0.0.1:7656 innerhalb 3 s auf Android, **Then** zeigt die App eine Setup-Anleitung (Store/F-Droid-Links zu I2P-Android ≥ 2.14 bzw. i2pd-android ≥ 3.0, Schritt „SAM aktivieren“, Hinweis Router-Restart).
2. **Given** SAM antwortet, aber der Router hat noch keine Tunnel, **When** der erste Send fehlschlägt, **Then** zeigt das UI „Tunnel werden aufgebaut“ mit Retry.

### User Story 2 - Health-Status überall sichtbar (P1)

**Acceptance Scenarios**:

1. **Given** die Zustände aus Spec 001 (offline/initializing/ready/reconnecting), **Then** zeigt die UI sie unterscheidbar: Router offline / startet / online / Verbindung wird wiederhergestellt.
2. **Given** Desktop-Start, **Then** zeigt das UI „startet gebündeltes i2pd“ und wird online, sobald der Health-Check (Probe mit 5× Backoff, bestehend) passt.

## Requirements

- **FR-001**: Health-State-Machine aus `shared-i2p` konsumieren (kein zweites Status-System — Verfassung Art. V).
- **FR-002**: Onboarding-Screens (Android) mit Deep-Links +copybaren Statusdaten (b32-Adresse zur Diagnose).
- **FR-003**: Desktop: i2pd-Sidecar-Start sichtbar machen, Timeout-Logik (≤ 30 s) mit Eskalation.

## Success Criteria

- **SC-001**: Ein neuer Nutzer kommt ohne externe Anleitung von Installation bis „online“ (messbar via Smoke-Test-Protokoll).
- **SC-002**: Kein Zustand mehr, in dem die App still hängt (jeder Zustand hat UI-Feedback).

## Out of Scope

Router innerhalb der SecuChat-APK; Root-Modus; VPN-Modus-Router; iOS.

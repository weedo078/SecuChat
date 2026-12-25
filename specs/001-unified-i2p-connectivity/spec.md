# Feature Specification: Vereinheitlichte I2P-Konnektivitätsschicht (SAM v3.1)

**Feature Branch**: `001-unified-i2p-connectivity`

**Created**: 2026-12-25

**Status**: Draft

**Input**: Android und Desktop sollen identisch über I2P kommunizieren; historisch keine Interop zwischen beiden Implementierungen.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Ein SAM-Client für beide Plattformen (Priority: P1)

Als Nutzer möchte ich, dass Android und Windows über denselben SAM-v3.1-Client mit dem I2P-Netzwerk verbinden, damit Nachrichten plattformunabhängig ankommen.

**Why this priority**: Behebt die historische Interop-Wurzel (zwei parallele Protokoll-Implementierungen, null geteilter Code).

**Independent Test**: Dieselbe Wire-Testsuite läuft gegen beide Socket-Adapter (Node, Capacitor-Mock) und besteht identisch.

**Acceptance Scenarios**:

1. **Given** laufender Router auf 127.0.0.1:7656, **When** `startSession()` auf Android und Electron aufgerufen wird, **Then** beide `HELLO VERSION MIN=3.0 MAX=3.1` und `SESSION CREATE STYLE=STREAM` mit `RESULT=OK` abschließen.
2. **Given** dieselbe Wire-Testsuite, **When** sie gegen node-adapter und capacitor-adapter (In-Memory-/Mock-Socket) läuft, **Then** identische Ergebnisse (gleiche Tests, gleiche Assertions).
3. **Given** der gemergte Stand, **When** das Repo nach Protokollduplikaten durchsucht wird, **Then** existiert nur eine SAM-Implementierung (Verfassung, Artikel II).

---

### User Story 2 - Robuste Verbindung mit Auto-Reconnect (Priority: P2)

Als Nutzer möchte ich, dass Tunnelprobleme unsichtbar sind, damit der Chat weiterläuft.

**Why this priority**: I2P-Tunnel bauen langsam (1–10 min); ohne Backoff/Outbox entstehen Verbindungsstürme (bereits beobachtet: connectTo-Sturm auf Android, siehe Kommentar in samNative.ts).

**Independent Test**: Router-Kill-Test in vitest mit Fake-Timern.

**Acceptance Scenarios**:

1. **Given** aktive Session, **When** der Kontroll-Socket stirbt, **Then** baut der Client die Session mit gedeckeltem Backoff (1→2→4→8→15→30→60 s + Jitter) neu auf.
2. **Given** Router offline (ECONNREFUSED), **When** die App startet, **Then** zeigt das UI den Zustand „Router offline“, pollt alle 5 s und erholt sich ≤ 5 s nach Router-Start.
3. **Given** gesendete Nachricht ohne Ack, **When** die Verbindung wiederhergestellt ist, **Then** replays die Outbox jede Nachricht exakt einmal pro `msg.id` (Idempotenz).

---

### User Story 3 - Nachrichten-Framing mit Ack (Priority: P2)

Als Nutzer möchte ich Zustellbestätigungen, damit ich weiß, ob eine Nachricht angekommen ist.

**Why this priority**: Acks sind der sichtbare Beweis, dass der geteilte Stack End-to-End funktioniert.

**Independent Test**: Zwei Clients über einen Mock-Router; Nachricht → Ack-Schleife unter Zeitmessung.

**Acceptance Scenarios**:

1. **Given** ein eingehender Stream, **When** NDJSON-Frames ankommen (auch über TCP-Segmentgrenzen gesplittet oder zusammengeführt), **Then** emittiert der Parser typisierte Events ohne Verlust.
2. **Given** eine Nachricht vom Peer, **Then** geht ein Ack mit derselben `id` in < 10 s zurück.

---

### Edge Cases

- LeaseSet noch nicht veröffentlicht (passiver Peer, nie initierend) → `publishLeaseSet()` nach `SESSION CREATE` (bestehender Android-Workaround, verallgemeinert).
- i2pd erwartet/aussendet nur `\n`-Zeilenenden → Parser tolerant gegen `\r\n`.
- Peer-Destination als Base64 vs. b32 → Normalisierung zu b32 (SHA-256 → Base32), wie in `samNative.ts` bereits implementiert.
- `SIGNATURE_TYPE=7` (Ed25519) bei `DEST GENERATE` vorgegeben.
- Router-App installiert, aber SAM deaktiviert → klarer, unterscheidbarer Fehlerzustand (Detail-UX: Spec 005).
- i2pd implementiert SAM 3.2/3.3 nur teilweise → Client cappt auf 3.1, sendet keine OPTION-Parameter.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: `packages/shared-i2p` MUSS den SAM-v3.1-Kontrollkanal implementieren: `HELLO VERSION`, `SESSION CREATE/STATUS`, `DEST GENERATE`, `NAMING LOOKUP`.
- **FR-002**: `packages/shared-i2p` MUSS einen Socket-Adapter-Contract definieren (connect/read/listen/close + Events), implementiert als `node-adapter.ts` (Electron: `net`), `capacitor-adapter.ts` (Android: natives „SAM“-Plugin) und `ws-adapter.ts` (Web/PWA-Fallback über sam-proxy).
- **FR-003**: Stream-Handling (`STREAM CONNECT/ACCEPT/CLOSE`) MUSS denselben Adapter nutzen; eine Verbindung pro Kontakt, gecacht.
- **FR-004**: Framing MUSS NDJSON (`\n`-terminiert) sein: `{"v":1,"type":"hello"|"msg"|"ack"|"ping"|"pong","id","ts","body"}`.
- **FR-005**: Reconnect MUSS gedeckelten Backoff (≤ 60 s) + Jitter verwenden; die Outbox MUSS idempotent per `msg.id` replayen.
- **FR-006**: Android MUSS eine externe Router-App nutzen (I2P-Android ≥ 2.14 oder i2pd-android ≥ 3.0, SAM aktiviert); kein eingebetteter Router, kein nativer Neubau.
- **FR-007**: Desktop MUSS das gebündelte i2pd weiterverwenden, aber über den geteilten SAM-Client statt I2CP.
- **FR-008**: Die I2CP-Codepfade (`electron/src/i2p/i2cp-*.ts`, `streaming-protocol.ts`) MÜSSEN nach erfolgreicher Migration entfernt werden.
- **FR-009**: Das Web/PWA-Fallback (sam-proxy 7657) MUSS über denselben Adapter-Contract weiter funktionieren.

### Key Entities

- **SamSession**: id, destination (b64), privateKey (lokal verschlüsselt), style=STREAM, Status (initializing/ready/reconnecting/offline)
- **SamStream**: streamId, peer (b32), Richtung, Zustand
- **MessageEnvelope**: v, type, id (UUID), ts, body (OpenPGP-armored)
- **OutboxItem**: msg.id, Payload, Versuchszähler, letzter Fehler
- **Contact**: b32-Adresse, PGP-Fingerprint, Anzeigename

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Dieselbe Wire-Testsuite besteht auf beiden Adaptern; 100 % des Protokollcodes liegt im geteilten Paket.
- **SC-002**: Nachricht Android→Windows (und zurück) inkl. Ack in < 10 s bei laufenden Routern.
- **SC-003**: Reconnect nach Router-Restart ≤ 65 s Worst Case, ohne Doppelzustellung.
- **SC-004**: `electron/src/i2p/i2cp-*` gelöscht; `grep -r I2CP` findet keine aktiven Codepfade mehr (nur Historie/Docs).

## Assumptions

- Router-Apps bieten SAM v3.0/3.1 stabil an (verifiziert: I2P-Android 2.14.1 hat SAM-Toggle; i2pd implementiert 3.0/3.1 vollständig).
- Keine Datagramm-Sessions in v1 (i2pd parst Datagramm-Optionen von 3.2/3.3 nicht vollständig; STREAM + in-band Ack reicht für Chat).
- Android-Nutzer installieren eine Router-App (Onboarding-UX: Spec 005).
- Spec 002 (Monorepo) ist gemerged oder die Paketstruktur wird parallel angelegt (T000).

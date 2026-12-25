# Quickstart: 001 lokal verifizieren

## Zwei Router auf localhost (Interop-Test ohne Geräte)

1. i2pd installieren (`apt install i2pd` oder Release-Binary).
2. Zwei Instanzen mit getrennten Datadir/SAM-Ports:
   ```
   i2pd --datadir=/tmp/r1 --sam.enabled=true --sam.port=7656
   i2pd --datadir=/tmp/r2 --sam.enabled=true --sam.port=7657
   ```
3. Wire-Testkatalog gegen beide Ports:
   ```
   cd packages/shared-i2p && pnpm test
   ```
4. End-to-End (`scripts/interop-e2e.mjs`): Client A (r1) sendet OpenPGP-armored NDJSON-`msg` an die Destination von Client B (r2); B antwortet `ack`. Erwartung: < 10 s.
5. Robustheit: r2 killen → B wechselt nach `reconnecting`, baut ≤ 65 s wieder auf, Outbox replayt genau einmal.

## Manueller Geräte-Smoke-Test (wenn CI grün)

- Android: I2P-Android oder i2pd-android installieren, dort SAM aktivieren; SecuChat starten → Status „online“.
- Windows: SecuChat starten (gebündeltes i2pd) → Status „online“.
- Kontakt per `.secuchat`-Datei austauschen, Nachricht senden, Ack beobachten; beide Richtungen.
- Checkliste: `docs/interop-checklist.md` (aus Spec 003).

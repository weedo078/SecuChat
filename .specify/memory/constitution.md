# SecuChat-Projektverfassung (Constitution)

**Version**: 1.0.0 | **Ratifiziert**: 2026-12-25 | **Gilt für**: alle Features, PRs und KI-Agenten

## Präambel

SecuChat ist ein serverloser P2P-Messenger: Geräte verbinden sich direkt über das I2P-Netzwerk, Nachrichten sind Ende-zu-Ende verschlüsselt und für Dritte — einschließlich der Entwickler — unlesbar. Diese Verfassung bindet Mensch und KI-Agent gleichermaßen. Ein Feature, das gegen einen Artikel verstößt, darf nicht gemerged werden, ohne den Verstoß in `plan.md` (Complexity Tracking) explizit zu dokumentieren und zu begründen.

## Artikel I — Kein Server, kein Trust

- Es gibt keine zentrale Serverkomponente: kein Messaging-Relay, keine Konten, keine Telemetrie.
- Nachrichten laufen ausschließlich über I2P-Tunnel direkt zwischen den Geräten.
- Einzige Ausnahme: Release-Infrastruktur (GitHub Releases) verteilt Binaries, verarbeitet keine Nutzerdaten.

## Artikel II — Protokoll-Parität (Kernartikel)

- Android und Desktop MÜSSEN denselben Wire-Protokoll-Stack verwenden: SAM v3.1 zu einem lokalen Router (`127.0.0.1:7656`).
- Das Wire-Protokoll (SAM-Handshake + Chat-Framing) darf nur EINMAL implementiert werden: im gemeinsamen Paket `packages/shared-i2p`. Plattformcode adaptiert es nur über Socket-Adapter.
- I2CP ist für neue Codepfade auf keiner Plattform zulässig. Die bestehende I2CP-Implementierung (`electron/src/i2p/i2cp-*.ts`) wird migriert und danach entfernt.

## Artikel III — Anonymität & Metadaten

- Keine Funktionsänderung darf IPs, Kontakte oder Nachrichteninhalte außerhalb des Geräts exponieren.
- Logging niemals mit Klartext-Nachrichten oder Destination-Schlüsseln; nur Kurzformen (b32-Präfix, Hash-Kürzel).

## Artikel IV — Ende-zu-Ende-Verschlüsselung

- Nutzdaten werden vor dem Senden mit OpenPGP (ECC curve25519) verschlüsselt; SAM/I2P liefert nur anonymen Transport, keine Vertraulichkeit der Inhalte.
- Private Schlüssel (PGP + I2P-Destination) liegen ausschließlich lokal, passphrasengeschützt (AES-GCM + PBKDF2).

## Artikel V — Eine Codebasis

- Geteilte Logik (Protokoll, Krypto, Framing, Persistenz-Schema) gehört in Workspace-Pakete, nicht in App-Ordner-Duplikate.
- Eine zweite Implementierung desselben Protokolls ist ein Verfassungsverstoß.

## Artikel VI — Testbarkeit & Interop-Nachweis

- Jede Spec definiert messbare Akzeptanzkriterien (Given/When/Then).
- Interop Android↔Desktop ist CI-nachweisbar (Spec 003: zwei lokale Router, eine Nachricht, ein Ack). Ohne grünen Interop-Job kein Release.

## Artikel VII — Solo-Dev-Wartbarkeit

- Bevorzugte Reihenfolge: gepflegte Bibliothek > eigene Implementierung > nativer Code (JNI/NDK).
- Jede neue Abhängigkeit braucht eine begründete Notiz in `research.md`.
- Build muss mit einem Befehl pro Plattform laufen; CI deckt Android + Desktop ab.

## Governance

- Änderungen dieser Verfassung = eigener Commit `constitution: AMENDMENT …` mit Begründung im PR.
- Version erhöht sich bei jedem Amendment: MAJOR = Artikel gelockert, MINOR = Artikel präzisiert, PATCH = Formulierungsklarheit.

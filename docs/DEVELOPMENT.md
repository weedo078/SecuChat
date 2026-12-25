# Development Guide

Diese Datei enthält Informationen für Entwickler, die an SecuChat mitwirken möchten.

---

## Tech Stack

| Area | Technology |
|------|------------|
| Frontend | React 19 + TypeScript |
| Build | Vite 7 |
| Styling | Tailwind CSS + shadcn/ui |
| Desktop | Electron 33 |
| Cryptography | OpenPGP.js (ECC curve25519) |
| Anonymization | I2P via SAM v3.1 — geteilter Client `packages/shared-i2p` (Spec 001, bundled i2pd) |
| Storage | IndexedDB (local, encrypted at rest) |
| Contact exchange | `.secuchat` file import/export |

---

## Architecture

```
SecuChat (Electron)
├── main process
│   ├── i2pd (bundled binary, started on app launch)
│   └── SAM proxy (inline WebSocket :7657 → TCP :7656)
└── renderer (React app)
    ├── cryptoService   — PGP key generation, encrypt/decrypt
    ├── i2pService      — Identity, peer management, send/receive
    ├── samService      — SAM v3.1 protocol client (Migration → shared-i2p)
    └── storageService  — IndexedDB, AES-GCM encrypted keys

packages/shared-i2p   — EIN SAM-v3.1-Client für alle Plattformen (Spec 001):
                        Wire-Protokoll, NDJSON-Framing, Reconnect-Backoff,
                        idempotente Outbox, msg/ack. Adapter: node (Electron),
                        capacitor (Android), ws (Web/PWA via sam-proxy).
```

The browser renderer cannot do raw TCP, so the Electron main process runs an inline WebSocket-to-TCP bridge for the SAM protocol:

```
Renderer (WebSocket :7657) → Electron main → i2pd SAM (TCP :7656)
```

---

## Spec-Driven Development (Spec-Kit)

Features werden vor dem Code spezifiziert (siehe `CLAUDE.md`): Spec lesen → Verfassung prüfen (`.specify/memory/constitution.md`, Art. II: Wire-Code nur EINMAL in `packages/shared-i2p`) → Tasks abarbeiten (`specs/NNN-name/tasks.md`).

### Shared-I2P-Paket entwickeln

```bash
cd packages/shared-i2p
npm install
npm test        # vitest — 91 Tests: Wire-Suite × 4 Adapter + Unit + Lifecycle
npm run typecheck
```

Die Wire-Suite läuft identisch gegen In-Memory-, Node-TCP-, Capacitor-Mock- und WebSocket-Adapter (SC-001). Details und Integrationsanleitung: `packages/shared-i2p/README.md`. Interop-E2E gegen zwei lokale i2pd-Router: `npx tsx scripts/interop-e2e.mjs` (Vorbereitung Spec 003).

---

## Project Structure

```
SecuChat/
├── packages/
│   └── shared-i2p/             # Geteilter SAM-v3.1-Client (Spec 001)
│       ├── src/                # sam/, framing/, resilience/, adapters/, client.ts
│       └── test/               # Wire-Suite, Mock-Router, Lifecycle-Tests
├── app/                        # React/Vite frontend source
│   └── src/
│       ├── components/custom/  # App components
│       ├── services/           # crypto, i2p, storage, sam
│       └── contexts/           # AppContext (global state)
├── electron/                   # Electron wrapper
│   └── src/
│       ├── main.ts             # App lifecycle, i2pd, SAM proxy
│       └── preload.ts          # Context bridge
├── resources/
│   └── i2pd/
│       ├── win/i2pd.exe        # i2pd Binary (CI-downloaded, not in repo)
│       ├── linux/i2pd          # i2pd Binary (CI-downloaded, not in repo)
│       └── certificates/       # I2P network certificates (in repo)
├── sam-proxy/                  # Standalone SAM proxy (dev use only)
├── scripts/
│   └── interop-e2e.mjs         # E2E: zwei Router, msg→ack < 10 s (Spec 001/003)
├── specs/                      # Spec-Kit: specs/001-unified-i2p-connectivity/ …
└── plan/                       # Project docs & architecture notes
```

---

## Local Development

### Prerequisites

- Node.js 20+
- i2pd (für lokale Entwicklung: manuell installieren oder aus CI-Release kopieren)

### Run with Electron

```bash
# 1. Build the frontend
cd app && npm install && npm run build

# 2. Run Electron (starts bundled i2pd + SAM proxy automatically)
cd ../electron && npm install && npm run dev
```

### Run frontend standalone (browser)

```bash
# Terminal 1 — i2pd
i2pd --sam.enabled=true --sam.address=127.0.0.1 --sam.port=7656

# Terminal 2 — SAM proxy
cd sam-proxy && npm start

# Terminal 3 — frontend dev server
cd app && npm run dev
# → http://localhost:5173
```

### Build installer

```bash
cd electron
npm run dist:win    # Windows .exe
npm run dist:linux  # Linux .AppImage + .deb
```

### Other commands

```bash
cd app
npm run build      # Type-check + production build (→ app/dist/)
npm run lint       # ESLint
npx tsc --noEmit   # TypeScript check only

cd packages/shared-i2p
npm test           # Wire-Suite + Unit-Tests des geteilten SAM-Clients
npm run typecheck
```

---

## CI/CD

Every push to `main` automatically:
1. Bumps the patch version (`0.0.x`) and creates a git tag
2. Triggers a release build for Linux x64 and Windows x64
3. Publishes a GitHub Release with the installers attached

Workflows: `.github/workflows/`

Interop-Nachweis (Spec 003): zwei lokale Router, eine Nachricht, ein Ack als CI-Job — ohne grünen Interop-Job kein Release (Verfassung Art. VI).

---

## Interop-Nachweis (Spec 003)

Automatischer Nachweis, dass zwei Client-Implementierungen des SAM-v3.1-Stacks
dasselbe Protokoll sprechen — und dass echte Router dem Client mit `RESULT=OK`
antworten. Lokal und im CI identisch (FR-002).

```bash
# Lokal, deterministisch (localhost, kein Router nötig)
cd packages/shared-i2p && npm install
npx tsx ../../scripts/interop-e2e.mjs --mode mock --phase all

# Gegen zwei echte i2pd-Router (SAM 7656/7657, getrennte Datadir).
# Wichtig: i2pd bricht bei unbekannten Flags sofort ab — es gibt z. B. KEIN
# --tunnels.enabled. Und: http.enabled (Webconsole 7070), httpproxy (4444),
# socksproxy (4447), i2cp (7654) und sam.portudp (7655) binden Ports und
# kollidieren, wenn zwei Instanzen auf demselben Host laufen.
i2pd --datadir=/tmp/i2pd-a --sam.enabled=true --sam.address=127.0.0.1 \
     --sam.port=7656 --sam.portudp=7655 --httpproxy.enabled=false \
     --socksproxy.enabled=false --http.enabled=false --i2cp.enabled=false &
i2pd --datadir=/tmp/i2pd-b --sam.enabled=true --sam.address=127.0.0.1 \
     --sam.port=7657 --sam.portudp=7658 --httpproxy.enabled=false \
     --socksproxy.enabled=false --http.enabled=false --i2cp.enabled=false &
npx tsx ../../scripts/interop-e2e.mjs --mode real --phase handshake

# Voller Nachweis über einen echten I2P-Tunnel (1–10 min — lokal vorbehalten)
npx tsx ../../scripts/interop-e2e.mjs --mode real --phase all --timeout 600
```

Ausgabe: `RESULT=OK` bei Erfolg (Exit-Code 0), sonst `RESULT=FAIL` (Exit-Code 1).
Im CI läuft das als Job `interop-i2p` in `.github/workflows/unified-ci.yml`.

Manueller Geräte-Test (Android ↔ Windows): `docs/interop-checklist.md`.

---

## Security Details

- Messages leave the device only PGP-encrypted
- I2P Garlic routing hides both sender and receiver
- No central server, no user accounts, no logs
- Private key is passphrase-protected and AES-GCM encrypted at rest (PBKDF2, 100k iterations)
- Logging nur mit Kurzformen (b32-Präfixe) — nie Payloads oder Destination-Schlüssel (Verfassung Art. III)

---

## License

GNU Affero General Public License v3.0 (AGPL-3.0)

Any use, modification, or distribution of this code — including over a network — requires the source to be disclosed under the same license. Commercial closed-source use is not permitted.

See [LICENSE](LICENSE) for the full license text.

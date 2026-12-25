# Build & Deploy

## Browser PWA

### Production Build

All commands run from `app/`:

```bash
cd app
npm run build
```

This runs TypeScript type-checking first, then Vite builds the output into `app/dist/`.

```
app/dist/
├── index.html
├── assets/
│   ├── index-<hash>.js
│   └── index-<hash>.css
└── ...
```

The build is a fully static bundle — no server-side rendering, no Node.js runtime required at serving time.

### Type Checking Only

```bash
cd app
npx tsc --noEmit
```

### Linting

```bash
cd app
npm run lint
```

### Tests

```bash
cd app
npm run test          # run once (Vitest)
npm run test:watch    # watch mode
```

### Preview the Production Build

```bash
cd app
npm run preview
```

Serves `dist/` locally at `http://localhost:4173` using Vite's preview server.

## Android

### Prerequisites

- Android Studio with SDK
- Connected device or emulator

### Build & Run

```bash
cd app
npm run build:android    # build + Capacitor sync
npm run cap:open         # open in Android Studio
npm run cap:run          # run on connected device
```

Individual Capacitor commands:

| Command | Description |
|---------|-------------|
| `npm run cap:sync` | Sync web assets + plugins to Android project |
| `npm run cap:copy` | Copy web assets only |
| `npm run cap:open` | Open in Android Studio |
| `npm run cap:run` | Build and run on device/emulator |

### Release-Signing

`build-release-android` signiert das APK im CI via `apksigner`. Dafür müssen zwei GitHub-Secrets gesetzt sein, sonst bricht der Release-Build mit klarem `::error::` ab und produziert kein Release-Asset.

**Keystore erzeugen (einmalig, lokal):**

```bash
keytool -genkey -v -keystore release.jks -alias secuchat \
        -keyalg RSA -keysize 4096 -validity 25000
```

Der Alias `secuchat` ist im Workflow hartkodiert (`--ks-key-alias "secuchat"`) — abweichende Aliase führen zu `apksigner sign`-Fehlern (`key not found`).

**Base64-kodieren + in Secrets packen:**

```bash
base64 -w0 release.jks        # → Secret RELEASE_KEYSTORE_BASE64
# Passwort (selbst merken!)   # → Secret RELEASE_KEYSTORE_PASSWORD
```

Die Secrets werden unter `Settings → Secrets and variables → Actions` (Repository-Scope) gesetzt. GitHub maskiert sie in Logs automatisch (`***`); der Klartext taucht nirgends im Workflow-Yaml oder Repo auf. `set -euo pipefail` + `chmod 600` + `rm` im selben CI-Step garantieren, dass die `.jks`-Datei nie in `$GITHUB_WORKSPACE` landet und keinen Upload-Glob trifft.

**Rotation:** Bei Schlüsselverlust ist kein Upgrade-Pfad möglich — das ist Android-Standardverhalten, nicht SecuChat-spezifisch. Vor dem ersten signierten Public-Release rotieren ist kostenlos (es gibt noch keine User, die ein signiertes APK installiert haben); danach ist eine Rotation nur via "neue App-Identity" möglich (Play App Signing, anderer Package-Name, …).

**Manuelle Notfall-Signierung** (z.B. für lokal gebautes Test-APK aus dem `app/android/app/build/outputs/apk/release/`-Ordner):

```bash
"$ANDROID_HOME/build-tools/36.0.0/apksigner" sign \
    --ks release.jks --ks-key-alias secuchat \
    --ks-pass pass:$YOUR_PW --key-pass pass:$YOUR_PW \
    --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true \
    --out app-release.apk app-release-unsigned.apk
```

**Verifikation nach `apksigner sign`:**

```bash
# 1. META-INF-Signatur-Files vorhanden (v1 JAR signing)
unzip -l app-release.apk | grep -E 'META-INF/.*\.(RSA|SF|MF)'

# 2. apksigner akzeptiert die Datei
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs app-release.apk

# 3. Real-Install auf einem Test-Gerät
adb install -r app-release.apk
```

## Desktop (Electron)

### Prerequisites

- Electron dependencies installed: `cd electron && npm install`

### Build

```bash
cd electron
npm run build          # compile TypeScript main process
npm run dist           # build + package with electron-builder
```

Platform-specific builds:

| Command | Output |
|---------|--------|
| `npm run dist` | Default platform (auto-detected) |
| `npm run dist:linux` | AppImage + deb (x64) |
| `npm run dist:win` | NSIS installer (x64, requires admin) |

The Electron build bundles:
- The compiled web app from `app/dist/` (as extraResource)
- The shared SAM client from `packages/shared-i2p/dist/` (as extraResource)
- **Windows only:** the i2pd router from `electron/resources/i2pd/` (as extraResource `i2pd`) — fetched at build time by `electron/scripts/fetch-i2pd.mjs` (pinned version, SHA-512 verified against the upstream `SHA512SUMS`)
- The setup scripts `setup-i2p.ps1` / `setup-i2p.sh` (as extraResource `scripts/`) — the error dialog points at these paths, so they must really be in the package
- SQLite via better-sqlite3 for local storage

Build output goes to `electron/release/`.

### Windows installer behaviour (Spec 007)

| Property | Value | Why |
|---|---|---|
| Installation type | user installation (`perMachine: false`) → `%LOCALAPPDATA%\Programs\SecuChat` | no admin rights needed |
| UAC | never requested (`requestedExecutionLevel: asInvoker`, `allowElevation: false`) | no elevation prompt, no SmartScreen "admin" suspicion |
| Defender | the installer touches **no** Defender setting — no exclusion paths, no `Add-MpPreference` | an installer that disables AV protection is a classic malware pattern and was what triggered the Defender alerts |
| Bundled router | `resources/i2pd/i2pd.exe` + `i2pd.conf` + `certificates/`, started by SecuChat as a child process on SAM 127.0.0.1:7656 | the app works right after the install |

> **SmartScreen:** without a code signing certificate Windows shows
> *"Windows protected your PC"* / *"Unknown publisher"*. The signing hook is
> prepared (see below) — as soon as the secrets exist, the same build produces
> a signed installer.

### Windows code signing

The Windows jobs pass the optional secrets to electron-builder:

```yaml
env:
  CSC_LINK: ${{ secrets.WIN_CSC_LINK }}
  CSC_KEY_PASSWORD: ${{ secrets.WIN_CSC_KEY_PASSWORD }}
```

`WIN_CSC_LINK` is the base64 encoded `.pfx` (or the path to it),
`WIN_CSC_KEY_PASSWORD` its password. While both are empty, electron-builder
builds unsigned — the installer still runs without UAC. Fill in the secrets
and the very same workflow produces a signed installer.

### Fetching the router binary

```bash
cd electron
node scripts/fetch-i2pd.mjs            # fetch if missing/outdated
node scripts/fetch-i2pd.mjs --force    # re-download
node scripts/fetch-i2pd.mjs --check    # verify an existing layout only
```

The script is wired into `npm run build` (via `prebuild`), so a normal
build fetches the router automatically. It is skipped on Linux/macOS —
there the router comes from the system package manager.

## Deploying as a Static Site

Because the output is static HTML + JS + CSS, it can be served from any static host:

### Nginx example

```nginx
server {
    listen 443 ssl;
    server_name chat.example.com;

    root /var/www/secuchat/dist;
    index index.html;

    # SPA fallback — all routes serve index.html
    location / {
        try_files $uri $uri/ /index.html;
    }

    # Security headers
    add_header Content-Security-Policy "default-src 'self'; connect-src 'self' ws://127.0.0.1:7657 http://127.0.0.1:7070; script-src 'self'; style-src 'self' 'unsafe-inline';" always;
    add_header X-Frame-Options DENY always;
    add_header X-Content-Type-Options nosniff always;
}
```

### GitHub Pages

1. Build locally: `npm run build`
2. Push `app/dist/` to the `gh-pages` branch (or configure Pages to serve from `dist/`)

### Cloudflare Pages / Netlify / Vercel

Set the build command to `npm run build` and the output directory to `app/dist`.

## PWA Considerations

SecuChat is a PWA. The service worker and manifest are configured via Vite. For PWA install prompts and offline support to work:

- The app **must be served over HTTPS** (or `localhost`)
- The server must serve `manifest.webmanifest` with correct MIME type (`application/manifest+json`)

## sam-proxy Deployment

The sam-proxy must run on the **same machine as the user's browser**, not on the web server. It connects to the user's local i2pd instance.

There is no production deployment of the sam-proxy — it is a local helper process. Each user runs it on their own device.

```bash
# Users run this locally alongside i2pd
cd sam-proxy
npm start
```

## Content Security Policy Notes

The app makes two local connections that must be allowed in your CSP:

| Destination | Purpose |
|-------------|---------|
| `ws://127.0.0.1:7657` | SAM proxy WebSocket |
| `http://127.0.0.1:7070` | i2pd web console (tunnel readiness check) |

If you tighten the CSP in production, ensure these are included in `connect-src`.

## Vite Configuration

Key settings in `app/vite.config.ts`:

- Path alias: `@` → `src/`
- Output: `dist/`
- Base: `./` (relative paths — needed for Electron and Android)
- Plugin: `@vitejs/plugin-react`

No custom Vite plugins are required for I2P functionality.

# I2P Setup

SecuChat routes all traffic through the [I2P](https://geti2p.net/) anonymous network. Setup differs by platform:

## Architecture

```
Browser (PWA)           Android                     Desktop (Electron)
    │ WS :7657            │ TCP :7656                  │ WS :7657 (bundled)
    ▼                     ▼                            ▼
sam-proxy              shared-i2p                   bundled sam-proxy
    │ TCP :7656           │ SAM (Plugin „SAM")          │ TCP :7656
    ▼                     ▼                            ▼
i2pd                  Router-App (i2pd-android      bundled i2pd
    │                     oder I2P-Android ≥ 2.14)      │
    ▼                     │                             ▼
                 I2P network
```

Alle drei Wege nutzen denselben geteilten SAM-v3.1-Client (`packages/shared-i2p`, Spec 001). **Android benötigt zwingend eine externe Router-App mit aktiviertem SAM** — kein eingebetteter Router, kein I2CP (Spec 001, FR-006).

### Browser PWA — You need both i2pd and sam-proxy running manually
### Android — Install a router app (i2pd-android ≥ 3.0 or I2P-Android ≥ 2.14) and enable SAM
### Desktop — the i2pd router is bundled and started automatically (Windows)

On Windows SecuChat ships the i2pd router inside the installer and starts
it as a child process on SAM `127.0.0.1:7656`. Nothing to install, nothing
to configure. On Linux/macOS the router comes from the system package
manager (`sudo apt install i2pd`).

---

## Step 1 — Install i2pd

### Linux (Debian / Ubuntu)

```bash
sudo apt install i2pd
```

### Linux (Arch)

```bash
sudo pacman -S i2pd
```

### Linux (Fedora)

```bash
sudo dnf install i2pd
```

### macOS

```bash
brew install i2pd
```

### Windows

Download the installer from the [i2pd releases page](https://github.com/PurpleI2P/i2pd/releases).

### Android

Install one of the supported router apps:

- **i2pd-android ≥ 3.0** ([F-Droid](https://f-droid.org/packages/ru.i2pd.app/)) — SAM in der App-Konfiguration aktivieren.
- **I2P-Android ≥ 2.14** ([Google Play Store](https://play.google.com/store/apps/details?id=net.i2p.android)) — SAM-Toggle für Drittanbieter-Apps aktivieren (Router-Restart nötig).

After installation:

1. Open the router app.
2. Enable **SAM** (i2pd-android: App-Settings → SAM-Port 7656; I2P-Android: Settings → Advanced → SAM toggle).
3. Enable "Activate on boot" and set bandwidth to **Maximum**.
4. Start the router and return to SecuChat.

SecuChat verbindet sich über das native „SAM“-Plugin direkt mit TCP-Port **7656** (Spec 001: geteilter SAM-Client statt I2CP).

---

## Step 2 — Enable the SAM API

Edit your i2pd configuration file:

| OS | Config path |
|----|------------|
| Linux | `/etc/i2pd/i2pd.conf` |
| macOS (Homebrew) | `/usr/local/etc/i2pd/i2pd.conf` |
| Windows | `%APPDATA%\i2pd\i2pd.conf` |
| Android | Router-App → i2pd-android: SAM-Option in der App; I2P-Android: Settings → Advanced → SAM |

Add or uncomment:

```ini
[sam]
enabled = true
address = 127.0.0.1
port = 7656
```

**Ohne aktiviertes SAM zeigt SecuChat einen eigenen, unterscheidbaren Fehlerzustand „Router offline / SAM deaktiviert"** (Spec 001 Edge Case; Detail-UX folgt in Spec 005).

---

## Step 3 — Start i2pd

```bash
# Linux systemd
sudo systemctl enable --now i2pd

# macOS / manual
i2pd --sam.enabled=true --sam.address=127.0.0.1 --sam.port=7656

# Android
Open the router app and start it (i2pd-android: play button; I2P-Android: long-press)
```

**First start:** i2pd needs 5–10 minutes to integrate into the I2P network and build inbound tunnels. Subsequent starts are much faster. SecuChat zeigt währenddessen den Status `initializing` und danach `ready`.

---

## Step 4 — Start the SAM proxy

The proxy ships with SecuChat in `sam-proxy/`. *(Nur für Browser/PWA nötig — Android (natives Plugin) und Desktop (gebündelter Proxy) brauchen ihn nicht.)*

```bash
cd sam-proxy
npm install   # first time only
npm start
```

The proxy listens on **port 7657** by default and forwards to i2pd on port 7656.

---

## Step 5 — Configure SecuChat (Browser)

1. Open **Settings → I2P**
2. Enable **SAM Bridge**
3. Set host to `127.0.0.1`, port to `7657`
4. Click **Test connection**

A green indicator means the connection is working. A yellow indicator means SAM is connected but inbound tunnels are not yet established (wait 1–3 minutes).

---

## Android Setup

Android verbindet sich über das native „SAM“-Plugin direkt mit der Router-App — kein WebSocket-Proxy, kein I2CP (Spec 001, FR-006).

### Step 1 — Router-App installieren

**i2pd-android ≥ 3.0** (F-Droid) oder **I2P-Android ≥ 2.14** (Play Store) installieren.

### Step 2 — SAM aktivieren

- **i2pd-android**: App öffnen → Einstellungen → **SAM** aktivieren (Port 7656).
- **I2P-Android**: Settings → Advanced → **SAM-Toggle** aktivieren (Router danach neu starten — der Toggle erfordert einen Restart).

### Step 3 — Bandwidth and network

- **"Activate on boot"** aktivieren, damit der Router mit dem Gerät startet.
- **Upload/Download-Bandbreite auf Maximum** (oder das höchste Profil des Tarifs).
- **UPnP** aktivieren, damit eingehende Tunnel ohne Port-Forwarding entstehen.

### Step 4 — Router starten

Router-App starten und 5–10 Minuten für die erste Integration ins I2P-Netz einplanen.

### Step 5 — Use SecuChat

Open SecuChat. The app connects directly via the native SAM plugin (TCP 7656). No additional configuration needed.

The background service (`backgroundService`) keeps the I2P connection alive when the app is backgrounded.

---

## Desktop (Electron) Setup

On Windows the installer ships the i2pd router and SecuChat starts it automatically — setup is largely automatic.

### Step 1 — Install SecuChat Desktop

Download the installer for your platform (see [Build & Deploy](Build-and-Deploy)) and install it.

The Windows installer runs as a **user installation** (no admin rights, no UAC prompt) and does not change any Defender setting.

### Step 2 — First launch

On first launch, the Electron main process automatically:
1. Checks whether a router already answers on SAM 127.0.0.1:7656 — if so, your own router is used and nothing is started
2. Otherwise starts the bundled i2pd router (log: `%APPDATA%\SecuChat\i2pd\i2pd.log`)
3. Connects the app over SAM v3.1

Just wait for the green status indicator. The initial I2P integration takes 5–10 minutes on first run.

> **Prefer Java I2P?** Use `resources/scripts/setup-i2p.ps1` from the installation
> folder. Note that Java I2P has the SAM bridge **disabled by default** —
> enable it in the router console (`http://127.0.0.1:7070/configclients` →
> *Run all clients*), otherwise SecuChat cannot connect.

---

## Status Indicators

The header shows a colored dot:

| Color | Meaning |
|-------|---------|
| Green | SAM connected, inbound tunnels ready (`ready`) |
| Yellow | SAM connected, tunnels building (`initializing`) |
| Red | Not connected (`offline` / `reconnecting`) |

---

## Troubleshooting

**"SAM proxy not reachable"**
Make sure `npm start` is running in `sam-proxy/` and that port 7657 is not blocked by a firewall.

**"SAM connection failed" / Router-App installiert, aber SAM aus**
i2pd may not be running, or SAM is not enabled in its config. Check `sudo systemctl status i2pd`. Auf Android: SAM-Toggle in der Router-App prüfen (Spec 001 behandelt das als eigenen Fehlerzustand).

**Peer unreachable / CANT_REACH_PEER**
The other user's I2P node has not published its LeaseSet yet. Wait 1–3 minutes and retry. This is normal on first connection — Tunnelaufbau dauert 1–10 Minuten. Der geteilte Client retryt mit gedeckeltem Backoff und replayt die Outbox automatisch.

**Cannot reach the app at all after restart**
i2pd assigns a stable address only when you reuse the same SAM destination (private key). SecuChat stores this automatically (verschlüsselt, Art. IV). If you deleted local storage, a new address is generated.

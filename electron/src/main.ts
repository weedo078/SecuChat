import {
  app,
  BrowserWindow,
  ipcMain,
  shell,
  dialog,
  protocol,
  session,
  Menu,
  MenuItem,
  type MenuItemConstructorOptions,
} from 'electron';
import { join, normalize } from 'path';
import { existsSync } from 'fs';
import { autoUpdater } from 'electron-updater';
import { I2PPlugin } from './i2p/i2p-plugin';
import { SamSharedPlugin } from './i2p/sam-shared';
import {
  I2P_EVENT_NAMES,
  parseCloseOpts,
  parseConnectToOpts,
  parseSendOpts,
  parseStartOpts,
  type I2PEventName,
} from './i2p/ipc-validators';
import { registerStorageIpcHandlers, unregisterStorageIpcHandlers } from './storage';
import {
  resolveRouterPaths,
  startRouter,
  stopRouter,
  SAM_PORT,
  type RouterOutcome,
  type RouterStatus,
} from './i2p/router-sidecar';


// ─── State ────────────────────────────────────────────────────────────────────

let mainWindow: BrowserWindow | null = null;
const i2pStatus = {
  isRunning: false,
  isReady: false,
  error: null as string | null,
  /**
   * Zustand des Router-Sidecars (Spec 007): 'unknown' | 'starting' |
   * 'ready' | 'external' | 'failed'.
   */
  router: {
    status: 'unknown' as RouterStatus,
    message: '' as string,
    binaryPath: null as string | null,
  },
};

/**
 * Push the current I2P status to every renderer.
 *
 * Channel is `i2p:event:i2pStatus`, NOT the legacy `i2p:status`. The preload
 * bridge (Task 8) only forwards `i2p:event:<name>` channels through
 * `onI2pEvent`, so a send on `i2p:status` would be silently undeliverable.
 *
 * Broadcasting to all windows (rather than `mainWindow` only) keeps this
 * consistent with the plugin event forwarding below; the app is
 * single-window today but `app.on('activate')` can create more.
 */
function broadcastI2pStatus(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    win.webContents.send('i2p:event:i2pStatus', { ...i2pStatus });
  }
}

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

// ─── Protocol Registration ────────────────────────────────────────────────────
// Must be done before app is ready

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { secure: true, standard: true, supportFetchAPI: true, corsEnabled: true } },
]);

// ─── Paths ────────────────────────────────────────────────────────────────────

const APP_DIST = app.isPackaged
  ? join(process.resourcesPath, 'app')
  : join(__dirname, '../../app/dist');
console.log('[Main] APP_DIST:', APP_DIST, '(isPackaged:', app.isPackaged, ')');

// Verify index.html exists
const indexHtmlPath = join(APP_DIST, 'index.html');
if (!existsSync(indexHtmlPath)) {
  console.error('[Main] CRITICAL: index.html not found at:', indexHtmlPath);
} else {
  console.log('[Main] index.html found at:', indexHtmlPath);
}

// ─── Window ─────────────────────────────────────────────────────────────────

// ─── App-Menüleiste & Kontextmenü (H6 / FR-010) ─────────────────────────────
//
// Das Menü kennt ausschließlich BEFEHLSNAMEN — die Logik bleibt im Renderer
// (Kanal `menu:command`). Rollen (Copy/Paste/Undo …) liefert Electron selbst.

/** Schickt einen Menübefehl an alle Renderer. */
function sendMenuCommand(command: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    win.webContents.send('menu:command', command);
  }
}

/**
 * Menüleiste mit allen Kernbefehlen der App.
 *
 * Beschriftungen auf Englisch (Electron-/Windows-Konvention, unabhängig von der
 * App-Sprache). Shortcuts: Strg+N (neuer Chat), Strg+F (Suche), Strg+L (sperren).
 */
function buildApplicationMenu(): void {
  const isMac = process.platform === 'darwin';

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? ([{ role: 'appMenu' }] as MenuItemConstructorOptions[])
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Chat',
          accelerator: 'CmdOrCtrl+N',
          click: () => sendMenuCommand('new-chat'),
        },
        {
          label: 'Add Contact…',
          accelerator: 'CmdOrCtrl+Shift+A',
          click: () => sendMenuCommand('add-contact'),
        },
        {
          label: 'Share My Contact File…',
          click: () => sendMenuCommand('share-contact'),
        },
        { type: 'separator' },
        {
          label: 'Settings…',
          accelerator: 'CmdOrCtrl+,',
          click: () => sendMenuCommand('open-settings'),
        },
        {
          label: 'Lock SecuChat',
          accelerator: 'CmdOrCtrl+L',
          click: () => sendMenuCommand('lock-app'),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Find…',
          accelerator: 'CmdOrCtrl+F',
          click: () => sendMenuCommand('focus-search'),
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Chats',
          accelerator: 'CmdOrCtrl+1',
          click: () => sendMenuCommand('open-chats'),
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About SecuChat',
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: 'About SecuChat',
              message: 'SecuChat',
              detail: `End-to-end encrypted messenger over I2P.\nVersion ${app.getVersion()}`,
            });
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * Rechtsklick-Kontextmenü (H6/FR-010).
 *
 * In Textfeldern stehen die Bearbeitungsbefehle, sonst nur „Copy“ — in einem
 * Eingabefeld muss die Zwischenablage bedienbar sein.
 */
function attachContextMenu(win: BrowserWindow): void {
  win.webContents.on('context-menu', (_event, params) => {
    const menu = new Menu();

    if (params.isEditable) {
      menu.append(new MenuItem({ role: 'cut' }));
      menu.append(new MenuItem({ role: 'copy' }));
      menu.append(new MenuItem({ role: 'paste' }));
      menu.append(new MenuItem({ role: 'selectAll' }));
    } else if (params.selectionText) {
      menu.append(new MenuItem({ role: 'copy' }));
      menu.append(new MenuItem({ role: 'selectAll' }));
    } else {
      return;
    }

    menu.popup();
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'SecuChat',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    // Only open DevTools with explicit --devtools flag or OPEN_DEVTOOLS=1 env var
    if (process.argv.includes('--devtools') || process.env.OPEN_DEVTOOLS === '1') {
      mainWindow.webContents.openDevTools();
    }
  } else {
    const indexPath = join(APP_DIST, 'index.html');
    console.log('[Main] Loading file:', indexPath);
    mainWindow.loadFile(indexPath).catch((err) => {
      console.error('[Main] Failed to load index.html:', err);
      dialog.showErrorBox('Loading Error', `Failed to load app: ${err.message}`);
    });
  }

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    console.error('[Main] Failed to load:', errorCode, errorDescription);
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    broadcastI2pStatus();
  });

  attachContextMenu(mainWindow);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

// ─── I2P Initialization ───────────────────────────────────────────────────

/**
 * I2P transport endpoint of the locally-installed router. Spec 001 / T023:
 * the ACTIVE backend is the shared SAM v3.1 client (`packages/shared-i2p`,
 * SAM listens on 7656). The legacy Java-I2CP path (7654) stays available as
 * fallback via `SECUCHAT_I2P_BACKEND=i2cp` until T050 removes it — see the
 * constitution (Art. VI) and spec 001 tasks.md.
 */
const I2P_HOST = '127.0.0.1';
/** Historic renderer-side default (I2CP). The SAM backend maps 7654 → 7656. */
const I2CP_PORT = 7654;
const I2CP_NICKNAME = 'SecuChat';
/**
 * SAM-Port des lokalen Routers. Quelle der Wahrheit ist der Sidecar
 * (electron/src/i2p/router-sidecar.ts) — der Sidecar startet den Router
 * auf demselben Port, auf dem der Transport spricht.
 */

/**
 * I2P backend selection (Spec 001 / T023).
 *
 * Default `sam` — the ONE shared wire implementation (Verfassung Art. II).
 * `SECUCHAT_I2P_BACKEND=i2cp` reactivates the legacy I2CP implementation as
 * fallback (wird mit T050 entfernt, sobald der Interop-Job aus Spec 003 grün
 * ist).
 */
const I2P_BACKEND: 'sam' | 'i2cp' =
  process.env.SECUCHAT_I2P_BACKEND === 'i2cp' ? 'i2cp' : 'sam';

/**
 * Both backends expose the identical surface used below (start/connectTo/
 * acceptIncoming/send/close/disconnect/getB32Address/isI2pAvailable + the
 * onI2p* event registrations) — the union is callable without casts.
 */
function getI2pBackend(): SamSharedPlugin | I2PPlugin {
  return I2P_BACKEND === 'sam' ? SamSharedPlugin.getInstance() : I2PPlugin.getInstance();
}

/**
 * Probe for a local I2P router and, if present, open the transport session.
 *
 * SAM backend: cheap TCP probe against the router's SAM port (7656) with the
 * retry schedule in SamSharedPlugin, then `start()` (shared client: HELLO →
 * DEST/SESSION → Accept-Loop). Legacy I2CP backend: probe + I2CP session on
 * 7654 (unchanged semantics).
 */
/**
 * Startet den mitgelieferten I2P-Router (Spec 007).
 *
 * Der Sidecar startet den Router nur, wenn auf dem SAM-Port noch nichts
 * antwortet — ein bereits laufender Router (z.B. i2pd aus dem Systempaket)
 * bleibt unangetastet (FR-004). Auf Nicht-Windows-Systemen gibt es keinen
 * gebündelten Router; dort meldet initializeI2P() den fehlenden Router.
 */
async function startBundledRouter(): Promise<void> {
  const paths = resolveRouterPaths({
    platform: process.platform,
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    userData: app.getPath('userData'),
  });

  if (!paths) {
    console.log('[Main] Kein gebuendelter Router fuer diese Plattform — Systemrouter erwartet.');
    return;
  }

  i2pStatus.router.status = 'starting';
  i2pStatus.router.message = 'I2P-Router wird gestartet …';
  broadcastI2pStatus();

  const outcome: RouterOutcome = await startRouter(paths, { samPort: SAM_PORT });
  i2pStatus.router.status = outcome.status;
  i2pStatus.router.message = outcome.message;
  i2pStatus.router.binaryPath = outcome.binaryPath ?? null;
  console.log('[Main] Router-Sidecar:', outcome.status, '-', outcome.message, outcome.error ?? '');
  broadcastI2pStatus();
}

/**
 * Pfad zum mitgelieferten Setup-Skript (FR-009). Der Fehlerdialog darf
 * nur Pfade nennen, die es im installierten Paket tatsaechlich gibt —
 * vorher zeigte er auf ein Skript, das nicht mitgeliefert wurde.
 */
function setupScriptPath(): string {
  const name = process.platform === 'win32' ? 'setup-i2p.ps1' : 'setup-i2p.sh';
  return app.isPackaged
    ? join(process.resourcesPath, 'scripts', name)
    : join(app.getAppPath(), 'scripts', name);
}

async function initializeI2P(): Promise<boolean> {
  const backendLabel = I2P_BACKEND === 'sam' ? `SAM (${SAM_PORT})` : `I2CP (${I2CP_PORT})`;
  console.log(`[Main] Probing I2P router availability (${backendLabel})...`);
  const plugin = getI2pBackend();

  const { available } = await plugin.isI2pAvailable();
  if (!available) {
    console.warn(`[Main] I2P router not available on ${I2P_HOST}:${I2P_BACKEND === 'sam' ? SAM_PORT : I2CP_PORT}`);
    i2pStatus.isRunning = false;
    i2pStatus.isReady = false;
    i2pStatus.error =
      'I2P-Router nicht erreichbar auf ' +
      I2P_HOST +
      ':' +
      (I2P_BACKEND === 'sam' ? SAM_PORT : I2CP_PORT) +
      '. Mitgelieferter Router: ' +
      (i2pStatus.router.binaryPath ?? 'nicht vorhanden');
    broadcastI2pStatus();
    return false;
  }

  try {
    const { b32Address } = await plugin.start({ host: I2P_HOST, port: I2CP_PORT, nickname: I2CP_NICKNAME });
    i2pStatus.isRunning = true;
    i2pStatus.isReady = true;
    i2pStatus.error = null;
    console.log('[Main] I2P session established, b32:', b32Address);
    broadcastI2pStatus();
    return true;
  } catch (error) {
    i2pStatus.isRunning = false;
    i2pStatus.isReady = false;
    i2pStatus.error = error instanceof Error ? error.message : 'Unknown error';
    console.error('[Main] I2P initialization error:', error);
    broadcastI2pStatus();
    return false;
  }
}

// ─── App lifecycle ────────────────────────────────────────────────────────

// Ensure userData is in a persistent location (not temp/portable mode)
const userDataPath = join(app.getPath('appData'), 'SecuChat');
app.setPath('userData', userDataPath);
console.log('[Main] userData path:', userDataPath);
console.log('[Main] App path:', app.getAppPath());
console.log('[Main] Exec path:', process.execPath);
console.log('[Main] isPackaged:', app.isPackaged);
console.log('[Main] CWD:', process.cwd());
console.log('[Main] I2P backend:', I2P_BACKEND);

app.whenReady().then(async () => {
  console.log('[Main] App ready, starting services...');

  // Register storage IPC handlers
  registerStorageIpcHandlers();

  // App-Menüleiste (H6/FR-010) — Befehlsnamen gehen per `menu:command` an den Renderer
  buildApplicationMenu();

  // Register custom protocol handler
  const protocolRegistered = protocol.registerFileProtocol('app', (request, callback) => {
    const url = request.url.replace(/^app:\/\//, ''); // strip 'app://'
    const filePath = normalize(join(APP_DIST, url || 'index.html'));
    console.log('[Main] Protocol request:', request.url, '->', filePath, 'exists:', existsSync(filePath));
    callback({ path: filePath });
  });
  console.log('[Main] Registered app:// protocol:', protocolRegistered, 'serving from:', APP_DIST);

  // Router-Sidecar (Spec 007): startet den mitgelieferten i2pd, falls auf
  // dem SAM-Port noch kein Router antwortet.
  await startBundledRouter();

  // Attach to the I2P router (SAM on 127.0.0.1:7656).
  const i2pSuccess = await initializeI2P();

  if (!i2pSuccess) {
    const activePort = I2P_BACKEND === 'sam' ? SAM_PORT : I2CP_PORT;
    const setupScript = setupScriptPath();
    const routerLine = i2pStatus.router.binaryPath
      ? 'Bundled router: ' + i2pStatus.router.binaryPath + '\n'
      : 'No bundled router on this platform — install one yourself.\n';
    const detailMsg =
      'SecuChat will start, but I2P connectivity will not work until a router is reachable.\n\n' +
      `SecuChat connects to an I2P router port on ${I2P_HOST}:${activePort} ` +
      `(backend: ${I2P_BACKEND === 'sam' ? 'SAM v3.1' : 'I2CP'}).\n\n` +
      routerLine +
      'Try:\n' +
      `1. Check the router log: ${join(app.getPath('userData'), 'i2pd', 'i2pd.log')}\n` +
      `2. Or install a router manually: ${setupScript}\n` +
      '3. Make sure the router is running and fully started\n' +
      `4. Confirm SAM is enabled and listening on ${I2P_HOST}:${activePort}\n\n` +
      `Details: ${i2pStatus.error ?? 'unknown error'}`;

    const result = await dialog.showMessageBox({
      type: 'warning',
      title: 'I2P Warning',
      message: 'Could not reach an I2P router',
      detail: detailMsg,
      buttons: ['Continue', 'Exit'],
      defaultId: 0,
    });

    if (result.response === 1) {
      app.quit();
      return;
    }
  }

  // Set CSP header for all requests
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws://127.0.0.1:7657 http://127.0.0.1:7070; media-src 'self' blob:; worker-src 'self' blob:"
        ]
      }
    });
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

/**
 * Tear down the I2P session. Safe to call repeatedly: `window-all-closed`
 * and `before-quit` both fire during a normal quit, and both backends'
 * `disconnect` no-op once torn down. Errors are logged rather than thrown so
 * a failed teardown cannot block app exit.
 */
async function shutdownI2P(): Promise<void> {
  try {
    await getI2pBackend().disconnect();
  } catch (error) {
    console.error('[Main] I2P disconnect failed:', error);
  }
  // Router-Sidecar: beendet wird nur der von uns gestartete Router — ein
  // extern gestarteter Router laeuft weiter (FR-005).
  stopRouter();
}

app.on('window-all-closed', async () => {
  console.log('[Main] All windows closed');
  unregisterStorageIpcHandlers();
  await shutdownI2P();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', async () => {
  console.log('[Main] Before quit');
  unregisterStorageIpcHandlers();
  await shutdownI2P();
});

// ─── Auto-Updater ─────────────────────────────────────────────────────────

// Note: Updates are verified via SHA-512 hash from latest.yml by electron-updater.
// For full security, code signing should be enabled to ensure latest.yml itself
// hasn't been tampered with: https://www.electron.build/code-signing
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = true;
autoUpdater.forceDevUpdateConfig = true; // Allow update testing in dev mode

function checkForUpdates(): void {
  if (isDev) {
    console.log('[Auto-Update] Skipped in development mode');
    return;
  }
  console.log('[Auto-Update] Checking for updates...');

  // Timeout safety: if check takes longer than 30s, force completion
  const timeout = setTimeout(() => {
    console.warn('[Auto-Update] Check timed out after 30s');
    mainWindow?.webContents.send('update:not-available');
  }, 30000);

  autoUpdater.checkForUpdates()
    .then((result) => {
      clearTimeout(timeout);
      console.log('[Auto-Update] Check completed:', result ? 'Update found' : 'No update');
    })
    .catch(err => {
      clearTimeout(timeout);
      const message = err.message || '';
      // Ignore 404s - no release yet or no update available
      if (message.includes('404') || message.includes('latest.yml')) {
        console.log('[Auto-Update] No update available (404)');
        mainWindow?.webContents.send('update:not-available');
        return;
      }
      console.error('[Auto-Update] Check failed:', err);
      mainWindow?.webContents.send('update:error', message);
    });
}

autoUpdater.on('checking-for-update', () => {
  console.log('[Auto-Update] Checking for update...');
  mainWindow?.webContents.send('update:checking');
});

autoUpdater.on('update-available', (info) => {
  console.log('[Auto-Update] Update available:', info.version);
  mainWindow?.webContents.send('update:available', {
    version: info.version,
    releaseDate: info.releaseDate,
  });
});

autoUpdater.on('update-not-available', () => {
  console.log('[Auto-Update] No updates available');
  mainWindow?.webContents.send('update:not-available');
});

autoUpdater.on('error', (err) => {
  // Ignore 404 errors - means no update is available or release doesn't have latest.yml
  const message = err.message || '';
  if (message.includes('404') || message.includes('latest.yml')) {
    console.log('[Auto-Update] No update channel available (404)');
    return;
  }
  console.error('[Auto-Update] Error:', err);
  mainWindow?.webContents.send('update:error', err.message);
});

autoUpdater.on('download-progress', (progress) => {
  console.log(`[Auto-Update] Download progress: ${progress.percent.toFixed(1)}%`);
  mainWindow?.webContents.send('update:progress', {
    percent: progress.percent,
    speed: progress.bytesPerSecond,
  });
});

autoUpdater.on('update-downloaded', (info) => {
  // Verify update integrity: electron-updater already validates sha512 from latest.yml,
  // but we log it explicitly for auditability
  if (info.sha512) {
    console.log('[Auto-Update] Update hash verified (sha512):', info.sha512.substring(0, 16) + '...');
  } else {
    console.warn('[Auto-Update] No SHA-512 hash in update metadata — integrity cannot be verified');
  }

  console.log('[Auto-Update] Update downloaded, ready to install');
  mainWindow?.webContents.send('update:downloaded', {
    version: info.version,
  });
});

// ─── IPC ─────────────────────────────────────────────────────────────────────

// Auto-updater IPC
ipcMain.handle('update:check', () => {
  checkForUpdates();
});

ipcMain.handle('update:download', async () => {
  console.log('[Auto-Update] Starting download...');
  try {
    await autoUpdater.downloadUpdate();
    return { success: true };
  } catch (err) {
    console.error('[Auto-Update] Download failed:', err);
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle('update:install', () => {
  console.log('[Auto-Update] Quitting and installing update...');
  autoUpdater.quitAndInstall();
});

// ─── I2P IPC ─────────────────────────────────────────────────────────────
//
// One handler per channel in `ALLOWED_I2P_CHANNELS` (electron/src/preload.ts).
// The preload allowlist gates *which* channel a renderer may invoke; the
// `parse*Opts` validators gate the *shape* of the payload. Both are required:
// IPC arguments are fully renderer-controlled, so an unvalidated `opts` would
// let a compromised renderer smuggle arbitrary fields into the plugin.
//
// A validator throwing inside an `ipcMain.handle` callback rejects the
// renderer's promise, surfacing as a normal Error at the `i2pInvoke` call site.
//
// The handlers target the ACTIVE backend (Spec 001: shared-i2p SAM default,
// I2CP fallback behind SECUCHAT_I2P_BACKEND=i2cp). Both expose the identical
// method surface.
//
// NOTE: the legacy `i2p:status` and `i2p:restart` handlers were removed.
// Both were i2pd-era and unreachable — neither appears in the preload
// allowlist (so `i2pInvoke` rejects them) and a repo-wide grep found no
// callers. Status is now *pushed* on `i2p:event:i2pStatus` instead. Restoring
// a pull-based status query would need a preload allowlist entry as well.

const i2pPlugin = getI2pBackend();

ipcMain.handle('i2p:start', (_event, opts: unknown) => i2pPlugin.start(parseStartOpts(opts)));
ipcMain.handle('i2p:connectTo', (_event, opts: unknown) => i2pPlugin.connectTo(parseConnectToOpts(opts)));
ipcMain.handle('i2p:acceptIncoming', () => i2pPlugin.acceptIncoming());
ipcMain.handle('i2p:send', (_event, opts: unknown) => i2pPlugin.send(parseSendOpts(opts)));
ipcMain.handle('i2p:close', (_event, opts: unknown) => i2pPlugin.close(parseCloseOpts(opts)));
ipcMain.handle('i2p:disconnect', () => i2pPlugin.disconnect());
ipcMain.handle('i2p:getB32Address', () => i2pPlugin.getB32Address());
ipcMain.handle('i2p:isAvailable', () => i2pPlugin.isI2pAvailable());

/** Broadcast one plugin event to every live renderer as `i2p:event:<name>`. */
function broadcastI2pEvent(eventName: I2PEventName, data: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    win.webContents.send(`i2p:event:${eventName}`, data);
  }
}

/**
 * Bridge one plugin event channel onto the IPC bus.
 *
 * `subscribe` is the backend's own `onI2pXxx` method — both backends expose
 * identical signatures, so `T` is inferred cleanly from the method parameter.
 */
function forwardI2pEvent<T>(eventName: I2PEventName, subscribe: (cb: (data: T) => void) => () => void): void {
  subscribe((data) => broadcastI2pEvent(eventName, data));
}

/**
 * Registering as a `Record<I2PEventName, …>` makes coverage exhaustive: adding
 * a name to `I2P_EVENT_NAMES` without wiring it here fails the type check.
 *
 * `i2pDelivery` (T041: queued→sent→acked) ist kein I2PEventName — es wird vom
 * SAM-Backend zusätzlich emittiert und separat geforwardet (siehe unten),
 * damit der Renderer-Store Statusübergänge ohne Polling mitbekommt.
 */
function registerI2pEventForwarding(): void {
  const forwarders: Record<I2PEventName, () => void> = {
    i2pStatus: () => forwardI2pEvent('i2pStatus', (cb) => i2pPlugin.onI2pStatus(cb)),
    i2pMessage: () => forwardI2pEvent('i2pMessage', (cb) => i2pPlugin.onI2pMessage(cb)),
    i2pStreamConnected: () => forwardI2pEvent('i2pStreamConnected', (cb) => i2pPlugin.onI2pStreamConnected(cb)),
    i2pStreamClosed: () => forwardI2pEvent('i2pStreamClosed', (cb) => i2pPlugin.onI2pStreamClosed(cb)),
  };
  for (const eventName of I2P_EVENT_NAMES) {
    forwarders[eventName]();
  }

  // T041 (nur SAM-Backend): Delivery-Events des shared Clients an alle
  // Renderer forwarden — eigenes Channel-Prefix, kein I2PEventName.
  // Das I2CP-Legacy-Backend hat dieses Event nicht.
  const shared = i2pPlugin as SamSharedPlugin;
  if (I2P_BACKEND === 'sam' && typeof shared.onI2pDelivery === 'function') {
    shared.onI2pDelivery((data) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue;
        win.webContents.send('i2p:event:i2pDelivery', data);
      }
    });
  }
}

// Registered at module scope so the forwarders are attached before
// `initializeI2P()` runs inside `app.whenReady()` and can therefore observe
// the `i2pStatus` event emitted by `plugin.start()`.
//
// Residual bootstrap race (Phase-4 follow-up): `I2PPlugin`'s ring buffer
// guarantees delivery to a late-attaching *main-process* listener, but a
// forwarded event is dropped if no renderer has loaded yet — `webContents.send`
// to a window whose preload has not run has no receiver. In practice only
// `i2pStatus` can fire that early (start() precedes createWindow()), and the
// `ready-to-show` hook re-pushes it via `broadcastI2pStatus()`. Stream events
// cannot precede a window because they require a renderer-initiated
// `i2p:connectTo`.
registerI2pEventForwarding();

// Check for updates on startup (after 5s delay)
app.whenReady().then(() => {
  setTimeout(() => {
    checkForUpdates();
  }, 5000);
});

// ─── Error Handling ───────────────────────────────────────────────────────

process.on('uncaughtException', (error) => {
  console.error('[Main] Uncaught exception:', error);
  shutdownI2P().finally(() => {
    dialog.showErrorBox(
      'Fatal Error',
      `An unexpected error occurred:\n${error.message}\n\nThe application will now exit.`
    );
    app.quit();
  });
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('[Main] Unhandled rejection at:', promise, 'reason:', reason);
});

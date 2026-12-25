import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';

/**
 * Allowed IPC channels for storage operations.
 * Must match StorageIpcChannels in app/src/services/storage/types.ts
 * and the handlers registered in electron/src/storage/ipc-handlers.ts.
 */
const ALLOWED_STORAGE_CHANNELS: ReadonlySet<string> = new Set([
  // Initialization
  'storage:init',
  // Passphrase management
  'storage:setPassphrase',
  'storage:clearPassphrase',
  'storage:hasPassphrase',
  // User operations
  'storage:saveUser',
  'storage:getUser',
  'storage:deleteUser',
  // Contact operations
  'storage:saveContact',
  'storage:getContact',
  'storage:getContactByFingerprint',
  'storage:getAllContacts',
  'storage:deleteContact',
  // Chat operations
  'storage:saveChat',
  'storage:getChat',
  'storage:getChatByContactId',
  'storage:getAllChats',
  'storage:deleteChat',
  // Message operations
  'storage:saveMessage',
  'storage:getMessage',
  'storage:getMessagesByChat',
  'storage:getMessagesByChatId',
  'storage:getLastSequence',
  'storage:getAllMessages',
  'storage:deleteMessage',
  'storage:deleteMessagesByChat',
  // Settings operations
  'storage:saveSettings',
  'storage:getSettings',
  'storage:saveSecuritySettings',
  'storage:getSecuritySettings',
  // Device operations (multi-device sync)
  'storage:saveDevice',
  'storage:getDevice',
  'storage:getDeviceByI2p',
  'storage:getAllDevices',
  'storage:deleteDevice',
  // Backup and restore
  'storage:createBackup',
  'storage:restoreBackup',
  'storage:clearAllData',
] as const);

/**
 * Allowed IPC channels for I2P operations.
 * MUST mirror the public methods on the active I2P backend — Spec 001/T023:
 * default `SamSharedPlugin` (electron/src/i2p/sam-shared.ts, shared-i2p SAM
 * client), fallback `I2PPlugin` (electron/src/i2p/i2p-plugin.ts, legacy I2CP;
 * `SECUCHAT_I2P_BACKEND=i2cp`). Both expose the identical method surface.
 * If you add a public method that the renderer should be able to call, add
 * the corresponding `i2p:<method>` channel here AND register an
 * `ipcMain.handle(...)` in main.ts.
 *
 * Currently allowed:
 *   - start            : bootstrap a transport session against the local router
 *   - connectTo        : open an outbound stream to a b32/b64 destination
 *   - acceptIncoming   : no-op (accept loop runs as background task)
 *   - send             : write UTF-8 payload to an open stream
 *   - close            : close an open stream
 *   - disconnect       : tear down the session
 *   - getB32Address    : return the local destination as b32
 *   - isAvailable      : TCP probe to the I2P router port
 */
const ALLOWED_I2P_CHANNELS: ReadonlySet<string> = new Set([
  'i2p:start',
  'i2p:connectTo',
  'i2p:acceptIncoming',
  'i2p:send',
  'i2p:close',
  'i2p:disconnect',
  'i2p:getB32Address',
  'i2p:isAvailable',
] as const);

/**
 * I2P event names that the renderer is allowed to subscribe to.
 * MUST mirror the event channels emitted by the active backend.
 * Channel wire format: `i2p:event:<eventName>`.
 *
 * `i2pDelivery` (T041) wird nur vom SAM-Backend (shared-i2p) emittiert:
 * `{ msgId, envelopeId, state: 'sent' | 'acked' | 'failed' }` — Korrelation
 * für queued→sent→acked im Renderer-Store.
 */
const I2P_EVENTS = [
  'i2pStatus',
  'i2pMessage',
  'i2pStreamConnected',
  'i2pStreamClosed',
  'i2pDelivery',
] as const;

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  version: process.env.npm_package_version ?? '0.0.1',
  isElectron: true,
  // Spec 007: Ab Windows liegt der i2pd-Router als ExtraResource im Paket
  // und wird von der App gestartet. Auf Linux/macOS kommt der Router aus
  // dem Systempaket.
  i2pdBundled: process.platform === 'win32',

  // Set by the main process after `I2PPlugin.isI2pAvailable()` probe runs
  // (Task 9 wires a `i2p:setAvailable` IPC handler that overwrites this
  // value at runtime via `contextBridge.exposeInMainWorld` re-exposure).
  // Until then, renderers should treat `false` as "probe not yet complete".
  i2pAvailable: false,

  // Storage IPC methods — validated against allowlist
  storageInvoke: (channel: string, ...args: unknown[]) => {
    if (!ALLOWED_STORAGE_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`IPC channel not allowed: ${channel}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },

  // I2P IPC methods — validated against allowlist.
  // Renderer-facing call shape: `i2pInvoke('start', { host, port, nickname })`.
  // The method name is joined with the `i2p:` prefix to form the channel
  // string; any method NOT in `ALLOWED_I2P_CHANNELS` is rejected.
  i2pInvoke: (method: string, ...args: unknown[]) => {
    const channel = `i2p:${method}`;
    if (!ALLOWED_I2P_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`I2P IPC channel not allowed: ${channel}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },

  // I2P event listener — validated against allowlist.
  // Renderer-facing callback signature: `(data: unknown) => void`.
  // Internally we receive Electron's `(event: IpcRendererEvent, data: unknown)`
  // tuple and unwrap it so callers don't see the raw Electron event object.
  // Returns an unsubscribe function that removes the listener.
  onI2pEvent: (eventName: string, callback: (data: unknown) => void): (() => void) => {
    if (!(I2P_EVENTS as readonly string[]).includes(eventName)) {
      throw new Error(`Unknown I2P event: ${eventName}`);
    }
    const channel = `i2p:event:${eventName}` as const;
    const wrapped = (_event: IpcRendererEvent, data: unknown): void => callback(data);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },

  /**
   * App-Menüleiste (H6/FR-010): der Main-Prozess sendet Befehlsnamen
   * ('new-chat', 'add-contact', 'share-contact', 'open-settings',
   * 'open-chats', 'focus-search', 'lock-app'). Die Logik bleibt im Renderer.
   *
   * Richtung: main -> renderer (nicht aufrufbar aus dem Renderer).
   */
  onMenuCommand: (callback: (command: string) => void): (() => void) => {
    const wrapped = (_event: IpcRendererEvent, command: string): void => callback(command);
    ipcRenderer.on('menu:command', wrapped);
    return () => {
      ipcRenderer.removeListener('menu:command', wrapped);
    };
  },

  // Auto-updater methods
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),

  // Auto-updater event listeners
  onUpdateChecking: (callback: () => void) => {
    ipcRenderer.on('update:checking', callback);
    return () => ipcRenderer.removeListener('update:checking', callback);
  },
  onUpdateAvailable: (callback: (event: unknown, data: { version: string; releaseDate: string }) => void) => {
    ipcRenderer.on('update:available', callback);
    return () => ipcRenderer.removeListener('update:available', callback);
  },
  onUpdateNotAvailable: (callback: () => void) => {
    ipcRenderer.on('update:not-available', callback);
    return () => ipcRenderer.removeListener('update:not-available', callback);
  },
  onUpdateProgress: (callback: (event: unknown, data: { percent: number; speed: number }) => void) => {
    ipcRenderer.on('update:progress', callback);
    return () => ipcRenderer.removeListener('update:progress', callback);
  },
  onUpdateDownloaded: (callback: (event: unknown, data: { version: string }) => void) => {
    ipcRenderer.on('update:downloaded', callback);
    return () => ipcRenderer.removeListener('update:downloaded', callback);
  },
  onUpdateError: (callback: (event: unknown, error: string) => void) => {
    ipcRenderer.on('update:error', callback);
    return () => ipcRenderer.removeListener('update:error', callback);
  },
});

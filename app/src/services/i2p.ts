/**
 * I2P Service — High-level API for I2P communication
 *
 * Sits on top of the platform transport. Manages identity, peers, message routing.
 *
 * Spec 001 / T022 — aktive Backends:
 *   - Android (natives „SAM“-Plugin vorhanden): shared-i2p SamClient via
 *     Capacitor-Adapter (`sharedI2pService`).
 *   - Electron/Desktop: IPC-Brücke — im Main-Prozess läuft seit T023 der
 *     geteilte SAM-Client (`SamSharedPlugin`), der Renderer bleibt auf der
 *     unveränderten IPC-Surface.
 *   - Browser/PWA: shared-i2p SamClient via sam-proxy WS-Adapter (aktiv,
 *     Default); Legacy-SAM-Bridge (`samService`) nur noch hinter
 *     `localStorage.secuchat_i2p_backend = 'legacy'`.
 *   - Android ohne natives „SAM“-Plugin: Legacy-I2CP-Plugin (i2pPlugin) —
 *     wechselt automatisch, sobald das Java-Plugin existiert.
 */

import nacl from 'tweetnacl';
import { toBase32, uint8ArrayToBase64, tryBase64ToUint8Array } from '@/utils/base32';
import { samService, type SAMConfig } from './i2pSam';
import { logger } from '@/utils/logger';
import { i2pPlugin } from './i2pPlugin';
import { platformService } from './platform';
import { sharedI2pService, hasCapacitorSamPlugin } from './sharedI2p';
import { type ElectronI2PAPI } from './electronI2pTypes';
export { samService, type SAMConfig };
export type { ElectronI2PAPI };

/**
 * Typed view of the `window.electronAPI` IPC surface used by the Electron
 * Desktop path. Mirrors the surface exposed by `electron/src/preload.ts`
 * (Task 8). Keep this in sync with that file; the renderer never reaches
 * Electron without going through `getElectronI2P()` below.
 */

/** Wire shape of `i2pMessage` events emitted by the Electron main process. */
interface ElectronI2PMessageEvent {
  streamId: number;
  data: string;
  peerDestination?: string;
  type?: string;
}

interface ElectronI2PStreamConnectedEvent {
  streamId: number;
  peerDestination?: string;
}

interface ElectronI2PStreamClosedEvent {
  streamId: number;
  reason?: string;
}

/** T041: Delivery-Event des Main-Prozesses (nur SAM-Backend). */
interface ElectronI2PDeliveryEvent {
  msgId?: string;
  envelopeId?: string;
  state?: 'sent' | 'acked' | 'failed';
}

/**
 * Returns the typed Electron IPC bridge, or `null` if we're not running
 * inside Electron (browser, Capacitor/Android, or no `electronAPI` exposed
 * by preload). Use this everywhere instead of inline `(window as any)` casts
 * — keeps the rest of the file strictly typed.
 */
function getElectronI2P(): ElectronI2PAPI | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { electronAPI?: ElectronI2PAPI }).electronAPI;
  return api ?? null;
}

export interface I2PIdentity {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
  b32Address: string;
  samDestination?: string;
  /** Öffentliche SAM-Destination (b64) — nötig für Capacitor-Restore (T022). */
  samDestinationPub?: string;
}

export interface I2PPeer {
  b32Address: string;
  publicKey: Uint8Array;
  samStreamId?: number;
  status: 'connecting' | 'connected' | 'disconnected';
  lastSeen: number;
  isOwnDevice?: boolean;
}

export interface I2PStatus {
  samConnected: boolean;
  samAvailable: boolean;
  address: string | null;
  error?: string;
  newDestinationGenerated?: boolean;
  leasesetPublished?: boolean;  // true when inbound tunnels are ready
}

/** T041: Statusübergang einer ausgehenden Nachricht (queued→sent→acked). */
export interface I2PDeliveryInfo {
  msgId: string;
  state: 'sent' | 'acked' | 'failed';
}

/**
 * Aktiver Transport im Renderer (Spec 001):
 *   - `shared`   — geteilter SamClient (Browser/PWA-WS bzw. Android-nativ)
 *   - `plugin`   — i2pPlugin: Android-nativ (Legacy-I2CP) oder Electron-IPC
 *   - `sambridge`— Legacy-WS-SAM-Bridge (Browser-Fallback hinter Flag)
 */
type ActiveBackend = 'shared' | 'plugin' | 'sambridge';

class I2PService {
  private identity: I2PIdentity | null = null;
  private peers: Map<string, I2PPeer> = new Map();
  private ownDevices: Set<string> = new Set();
  // Track in-flight connectToPeer calls to prevent connect storms
  private pendingConnects: Map<string, Promise<I2PPeer>> = new Map();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- incoming messages have dynamic structure
  private messageHandlers: ((from: string, message: any) => void)[] = [];
  private statusHandlers: ((status: I2PStatus) => void)[] = [];
  private deliveryHandlers: ((info: I2PDeliveryInfo) => void)[] = [];

  /** Aktiver Transport — steuert connect/send/sendFile-Dispatch (T022). */
  private activeBackend: ActiveBackend = 'sambridge';

  private currentStatus: I2PStatus = {
    samConnected: false,
    samAvailable: false,
    address: null,
    leasesetPublished: false,
  };
  private tunnelCheckInterval: ReturnType<typeof setInterval> | null = null;

  /**
   * Unsubscribe handles for the IPC event listeners registered by
   * `initializeViaElectronI2P`. Stored on the instance so `disconnect()`
   * can tear them down — otherwise a re-`initialize()` would stack
   * listeners and every inbound `i2pMessage` would be delivered N times.
   */
  private electronI2pUnsubs: Array<() => void> = [];

  /**
   * Init-Dispatch nach Plattform (Spec 001 / T022):
   *   Android + natives „SAM“-Plugin → shared-i2p (Capacitor-Adapter)
   *   Android ohne Plugin            → Legacy-I2CP-Plugin (bis T050-Äquivalent)
   *   Electron                       → IPC (Main = shared-i2p, T023)
   *   Browser/PWA                    → shared-i2p WS (aktiv) / Legacy hinter Flag
   */
  async initialize(config?: SAMConfig): Promise<I2PStatus> {
    if (platformService.isAndroidNative()) {
      if (hasCapacitorSamPlugin()) {
        return this.initializeViaSharedClient(config);
      }
      return this.initializeViaI2PPlugin(config);
    }
    if (platformService.isElectron()) {
      return this.initializeViaElectronI2P(config);
    }
    // Browser/PWA: shared-i2p ist aktiv — die Legacy-SAM-Bridge bleibt als
    // Fallback hinter `secuchat_i2p_backend=legacy` erreichbar.
    if (this.shouldUseSharedBackend()) {
      return this.initializeViaSharedClient(config);
    }
    return this.initializeViaSAMBridge(config); // browser fallback (Phase-5 removal)
  }

  /** Feature-Flag: Default = shared-i2p aktiv; 'legacy' schaltet zurück. */
  private shouldUseSharedBackend(): boolean {
    try {
      const override = typeof localStorage !== 'undefined'
        ? localStorage.getItem('secuchat_i2p_backend')
        : null;
      return override !== 'legacy';
    } catch {
      return true;
    }
  }

  private async initializeViaI2PPlugin(config?: SAMConfig): Promise<I2PStatus> {
    void config;
    this.activeBackend = 'plugin';
    const hostOverride = (typeof localStorage !== 'undefined'
      ? localStorage.getItem('secuchat_sam_host')
      : null) || '';
    try {
      const result = await i2pPlugin.initialize({
        host: hostOverride || '127.0.0.1',
        port: 7654,
        enabled: true,
      });
      this.currentStatus = {
        samConnected: true,
        samAvailable: true,
        address: result.b32Address,
        leasesetPublished: true,
      };
      if (result.b32Address && this.identity) {
        this.identity.b32Address = result.b32Address;
      }
      i2pPlugin.onMessage((from, data) => {
        try {
          const message = JSON.parse(data);
          this.messageHandlers.forEach(handler => handler(from, message));
        } catch {
          this.messageHandlers.forEach(handler => handler(from, data));
        }
      });
      i2pPlugin.onStreamConnected((streamId, peerDestination) => {
        logger.log('[I2P] stream connected:', streamId, peerDestination);
      });
      i2pPlugin.onStreamClosed((streamId, reason) => {
        logger.log('[I2P] stream closed:', streamId, reason);
      });
      await i2pPlugin.startAccepting();

      // Sync the live SAM b32 into the persisted user record. The native
      // plugin derives the b32 from whatever private key it currently has
      // loaded (which can change after `pm clear` + re-onboarding, or
      // after the IdentityStore generated a new destination because the
      // previous one failed to persist). Without this back-sync, the User
      // object in storage keeps a stale b32 and every STREAM CONNECT to
      // a peer fails with "LeaseSet not found" because no LeaseSet is
      // published under that address.
      await this.syncB32ToUser();

      this.notifyStatusChange();
      return this.currentStatus;
    } catch (e) {
      this.currentStatus = {
        samConnected: false,
        samAvailable: false,
        address: null,
        error: e instanceof Error ? e.message : 'I2P-Plugin init failed',
      };
      this.notifyStatusChange();
      return this.currentStatus;
    }
  }

  /**
   * shared-i2p (T022, aktiv): geteilter SamClient über
n   *   - Capacitor-Adapter (Android, natives „SAM“-Plugin), oder
   *   - sam-proxy WS-Adapter (Browser/PWA).
   *
   * Der Client kapselt HELLO/SESSION/DEST/Backoff/Outbox/Acks — App-seitig
   * ändern sich nur die Delivery-/Status-Events, nicht das Nachrichtenformat.
   */
  private async initializeViaSharedClient(config?: SAMConfig): Promise<I2PStatus> {
    const androidNative = platformService.isAndroidNative();
    const hostOverride = (typeof localStorage !== 'undefined'
      ? localStorage.getItem('secuchat_sam_host')
      : null) || '';
    const defaultPort = androidNative ? 7656 : 7657;
    const samConfig: SAMConfig = config || {
      host: hostOverride || '127.0.0.1',
      port: defaultPort,
      enabled: true,
    };

    this.ensureSharedHandlers();
    try {
      const result = await sharedI2pService.start({
        samHost: samConfig.host,
        samPort: samConfig.port,
        destPrivB64: this.identity?.samDestination,
        destPubB64: this.identity?.samDestinationPub,
        androidNative,
      });
      this.activeBackend = 'shared';

      // Identitäts-Sync: frische Identität → App persistiert verschlüsselt
      // (Art. IV); bestehende Identität → b32 aus der Session übernehmen.
      let newDestination = false;
      if (this.identity) {
        if (result.privB64 && this.identity.samDestination !== result.privB64) {
          this.identity.samDestination = result.privB64;
          newDestination = true;
        }
        if (result.pubB64 && !this.identity.samDestinationPub) {
          this.identity.samDestinationPub = result.pubB64;
        }
        if (result.b32) this.identity.b32Address = result.b32;
      }

      this.currentStatus = {
        samConnected: true,
        samAvailable: true,
        address: result.b32 || this.getAddress(),
        newDestinationGenerated: newDestination,
        leasesetPublished: true,
      };

      await this.syncB32ToUser();
      this.notifyStatusChange();
      return this.currentStatus;
    } catch (e) {
      this.currentStatus = {
        samConnected: false,
        samAvailable: false,
        address: null,
        error: e instanceof Error ? e.message : 'shared-i2p init fehlgeschlagen',
      };
      this.notifyStatusChange();
      return this.currentStatus;
    }
  }

  /**
   * Einmalige Handler-Registrierung am shared Backend (T022/T032/T041):
   * Status-Events → I2PStatus (UI-Anbindung), Delivery-Events → Store-Hook.
   */
  private sharedHandlersRegistered = false;

  private ensureSharedHandlers(): void {
    if (this.sharedHandlersRegistered) return;
    this.sharedHandlersRegistered = true;
    sharedI2pService.setHandlers({
      onMessage: (from, body) => {
        try {
          const message = JSON.parse(body);
          this.messageHandlers.forEach(handler => handler(from, message));
        } catch {
          this.messageHandlers.forEach(handler => handler(from, body));
        }
      },
      onDelivery: (info) => this.emitDelivery(info),
      onStatus: (status, detail) => {
        if (this.activeBackend !== 'shared') return;
        if (status === 'offline') {
          this.currentStatus = {
            ...this.currentStatus,
            samConnected: false,
            samAvailable: true,
            address: null,
            error: detail ?? 'I2P offline',
          };
          this.notifyStatusChange();
        } else if (status === 'reconnecting') {
          // Der Client treibt die Wiederherstellung selbst (US2) — für die
          // UI bleibt die Session "verbunden", solange sie nicht offline ist.
          this.currentStatus = { ...this.currentStatus, samConnected: true, error: undefined };
          this.notifyStatusChange();
        }
        // 'initializing' → kein UI-Flackern; 'ready' kommt als onReady.
      },
      onReady: (b32) => {
        this.currentStatus = {
          samConnected: true,
          samAvailable: true,
          address: b32 || this.currentStatus.address,
          error: undefined,
          leasesetPublished: true,
        };
        if (this.identity && b32) this.identity.b32Address = b32;
        this.notifyStatusChange();
      },
    });
  }

  private async syncB32ToUser(): Promise<void> {
    // Resolve the live b32 from whichever backend is currently driving us.
    // On Capacitor/Android we read from the native plugin; on Electron we
    // round-trip through the IPC bridge. Both branches share the same
    // user-record write-back below so a stale `user.i2pAddress` does not
    // poison STREAM CONNECT attempts with "LeaseSet not found".
    const liveB32 = await this.getLiveB32();
    if (!liveB32) return;

    // Phase-2 stub removed: the Electron I2CP layer now derives a real b32
    // locally from the privKey (see `electron/src/i2p/i2cp-socket-manager.ts`
    // `initialize()`) so the sentinel-guard is no longer needed. Any b32
    // that reaches here is a real wire-format address (`<52 chars>.b32.i2p`).
    try {
      const { storageService } = await import('./storage');
      const user = await storageService.getUser();
      if (!user) return;
      if (user.i2pAddress === liveB32) return;
      await storageService.saveUser({ ...user, i2pAddress: liveB32 });
      logger.log(
        '[I2P] synced stale user.i2pAddress to live b32:',
        user.i2pAddress?.slice(0, 12),
        '→',
        liveB32.slice(0, 12),
      );
    } catch (e) {
      logger.warn('[I2P] failed to persist live b32 to user record:', e);
    }
  }

  /**
   * Read the live b32 address from whichever I2P backend is active.
   * Returns `null` if no backend is reachable.
   */
  private async getLiveB32(): Promise<string | null> {
    if (this.activeBackend === 'shared') {
      return this.currentStatus.address ?? this.identity?.b32Address ?? null;
    }
    if (platformService.isAndroidNative()) {
      return i2pPlugin.getB32Address();
    }
    const electronI2p = getElectronI2P();
    if (electronI2p) {
      try {
        const result = await electronI2p.i2pInvoke('getB32Address') as { b32Address: string };
        return result.b32Address ?? null;
      } catch {
        return null;
      }
    }
    // SAM-bridge path uses samService.getB32Address(); we don't reach it
    // here because syncB32ToUser is only called from the Electron/I2PPlugin
    // init paths today. Keep this explicit so a future refactor doesn't
    // silently lose the b32.
    return null;
  }

  /**
   * Initialize I2P through the Electron `electronAPI.i2pInvoke` /
   * `onI2pEvent` IPC bridge. Since Spec 001 / T023 the MAIN process runs the
   * shared SAM client (`SamSharedPlugin`) — the renderer surface is
   * unchanged, the data path is no longer split between I2CP (inbound) and
   * sam-proxy WS (outbound).
   *
   * Failure modes (all return I2PStatus, never throw):
   *   - `window.electronAPI` undefined → "Electron-API nicht verfügbar"
   *   - I2P router not reachable (isAvailable=false) → router-missing text
   *   - start/acceptIncoming throws → propagates the message
   */
  private async initializeViaElectronI2P(config?: SAMConfig): Promise<I2PStatus> {
    void config;
    this.activeBackend = 'plugin';

    // Drop any previously-registered event listeners from an earlier
    // init — the IPC bridge would otherwise fire every i2pMessage event
    // N times where N = previous init count.
    this.clearElectronI2pListeners();

    const electronI2p = getElectronI2P();
    if (!electronI2p) {
      this.currentStatus = {
        samConnected: false,
        samAvailable: false,
        address: null,
        error: 'Electron-API nicht verfügbar',
      };
      this.notifyStatusChange();
      return this.currentStatus;
    }

    try {
      const { available } = await electronI2p.i2pInvoke('isAvailable') as { available: boolean };
      if (!available) {
        this.currentStatus = {
          samConnected: false,
          samAvailable: false,
          address: null,
          error: 'I2P-Router nicht erreichbar. Bitte i2pd/Java I2P mit SAM (7656) installieren und starten.',
        };
        this.notifyStatusChange();
        return this.currentStatus;
      }

      const result = await electronI2p.i2pInvoke('start', {
        host: '127.0.0.1',
        port: 7654, // Historischer Renderer-Default — das SAM-Backend mappt intern auf 7656.
        nickname: 'SecuChat',
      }) as { b32Address: string };

      this.currentStatus = {
        samConnected: true,
        samAvailable: true,
        address: result.b32Address,
        // Der shared Client publiziert die LeaseSet aktiv
        // (`publishLeaseSet`-Trick) und markiert ready erst danach.
        leasesetPublished: true,
      };

      // Wire event listeners. Each subscribe call returns an unsubscribe
      // function; we collect them so disconnect() can clean up.
      this.electronI2pUnsubs.push(
        electronI2p.onI2pEvent('i2pMessage', (raw: unknown) => {
          const data = raw as ElectronI2PMessageEvent;
          try {
            const message = JSON.parse(data.data);
            this.messageHandlers.forEach((h) => h(data.peerDestination ?? '', message));
          } catch {
            this.messageHandlers.forEach((h) => h(data.peerDestination ?? '', data.data));
          }
        }),
        electronI2p.onI2pEvent('i2pStreamConnected', (raw: unknown) => {
          const data = raw as ElectronI2PStreamConnectedEvent;
          logger.log('[I2P] stream connected:', data.streamId, data.peerDestination);
        }),
        electronI2p.onI2pEvent('i2pStreamClosed', (raw: unknown) => {
          const data = raw as ElectronI2PStreamClosedEvent;
          logger.log('[I2P] stream closed:', data.streamId, data.reason);
        }),
        // T032: Live-Status (reconnecting/offline/ready) aus dem Main-Prozess.
        electronI2p.onI2pEvent('i2pStatus', (raw: unknown) => {
          const data = raw as { connected?: boolean; b32Address?: string };
          if (typeof data?.connected !== 'boolean') return;
          this.currentStatus = {
            ...this.currentStatus,
            samConnected: data.connected,
            ...(data.b32Address ? { address: data.b32Address } : {}),
          };
          if (data.connected) this.currentStatus.error = undefined;
          this.notifyStatusChange();
        }),
        // T041: queued→sent→acked-Korrelation aus dem SAM-Backend.
        electronI2p.onI2pEvent('i2pDelivery', (raw: unknown) => {
          const data = raw as ElectronI2PDeliveryEvent;
          if (!data?.msgId || !data.state) return;
          this.emitDelivery({ msgId: data.msgId, state: data.state });
        }),
      );

      await electronI2p.i2pInvoke('acceptIncoming');

      // Sync the live b32 into the persisted user record — same rationale
      // as the Android path: the stored User.i2pAddress can drift from
      // the session's actual b32 after re-keying or re-onboarding.
      await this.syncB32ToUser();

      this.notifyStatusChange();
      return this.currentStatus;
    } catch (e) {
      this.clearElectronI2pListeners();
      this.currentStatus = {
        samConnected: false,
        samAvailable: false,
        address: null,
        error: e instanceof Error ? e.message : 'I2P init failed',
      };
      this.notifyStatusChange();
      return this.currentStatus;
    }
  }

  /** Unsubscribe every IPC event listener we registered. Idempotent. */
  private clearElectronI2pListeners(): void {
    for (const unsub of this.electronI2pUnsubs) {
      try {
        unsub();
      } catch {
        // Listener may already be detached (e.g. window closed); ignore.
      }
    }
    this.electronI2pUnsubs = [];
  }

  private async initializeViaSAMBridge(config?: SAMConfig): Promise<I2PStatus> {
    this.activeBackend = 'sambridge';
    // DEV/TEST: optionaler SAM-Bridge-Host via localStorage (z.B. Emulator→10.0.2.2, Telefon→Host-LAN-IP)
    const hostOverride = (typeof localStorage !== 'undefined'
      ? localStorage.getItem('secuchat_sam_host')
      : null) || '';
    const defaultPort = 7657;
    const samConfig: SAMConfig = config || {
      host: hostOverride || '127.0.0.1',
      port: defaultPort,
      enabled: true,
    };

    // Check if SAM proxy is available
    const samAvailable = await samService.isAvailable(samConfig);

    if (!samAvailable) {
      this.currentStatus = {
        samConnected: false,
        samAvailable: false,
        address: null,
        error: 'SAM-Proxy nicht erreichbar. Starten Sie sam-proxy und i2pd.',
      };
      this.notifyStatusChange();
      return this.currentStatus;
    }

    try {
      const connected = await samService.connect(samConfig);
      if (!connected) {
        this.currentStatus = {
          samConnected: false,
          samAvailable: true,
          address: null,
          error: 'SAM-Verbindung fehlgeschlagen.',
        };
        this.notifyStatusChange();
        return this.currentStatus;
      }

      let newDestinationGenerated = false;
      if (!this.identity?.samDestination) {
        logger.log('[I2P] Generating new SAM destination (none exists in identity)');
        const session = await samService.generateDestination();
        if (this.identity) {
          this.identity.samDestination = session.privateKey;
          newDestinationGenerated = true;
          this.currentStatus.newDestinationGenerated = true;
          logger.log('[I2P] New SAM destination generated, caller must persist it');
        }
      } else {
        logger.log('[I2P] Using existing SAM destination from identity');
      }

      const sessionPrivKey = this.identity?.samDestination;
      if (!sessionPrivKey) {
        throw new Error('SAM destination not available. Identity must be restored with samDestination before initializing I2P.');
      }

      const sessionNick = `sc-${Date.now()}`;
      await samService.createSession(sessionNick, sessionPrivKey);

      samService.startAcceptLoop();
      const b32 = await samService.getB32Address();
      if (b32 && this.identity) this.identity.b32Address = b32;
      logger.log(`[I2P] Session created. Our b32 address: ${b32?.slice(0, 30)}...`);

      this.currentStatus = {
        samConnected: true,
        samAvailable: true,
        address: b32 || this.getAddress(),
        newDestinationGenerated,
        leasesetPublished: false,
      };

      this.setupSAMListeners();
      this.notifyStatusChange();
      this.startTunnelCheck();
      return this.currentStatus;
    } catch (error) {
      this.currentStatus = {
        samConnected: false,
        samAvailable: true,
        address: null,
        error: error instanceof Error ? error.message : 'Unbekannter Fehler',
      };
      this.notifyStatusChange();
      return this.currentStatus;
    }
  }

  /**
   * Generate new I2P identity (Ed25519 keypair for local addressing).
   *
   * Preserves any samDestination that was already set via setSamDestination()
   * (e.g. by the auto-onboarding path which generates the SAM destination
   * via the native plugin before generateIdentity() runs). Without this
   * guard, a fresh identity object would drop the SAM destination and the
   * user record would be saved without one.
   */
  async generateIdentity(): Promise<I2PIdentity> {
    const keypair = nacl.sign.keyPair();
    const b32Address = toBase32(keypair.publicKey) + '.b32.i2p';

    // Preserve SAM destination if it was set before identity creation
    const existingSamDestination = this.identity?.samDestination;
    const existingSamDestinationPub = this.identity?.samDestinationPub;

    this.identity = {
      publicKey: keypair.publicKey,
      privateKey: keypair.secretKey,
      b32Address,
      ...(existingSamDestination ? { samDestination: existingSamDestination } : {}),
      ...(existingSamDestinationPub ? { samDestinationPub: existingSamDestinationPub } : {}),
    };

    // Zero the raw keypair bytes — identity now holds the only copy
    keypair.secretKey.fill(0);

    // If SAM is connected AND we don't already have a SAM destination
    // (e.g. set via setSamDestination() before generateIdentity()), reuse
    // it. Otherwise generate a fresh one.
    // This fixes a race where the auto-onboarding path sets the destination
    // via the native plugin first, then calls generateIdentity() which
    // would otherwise overwrite it with a second one.
    if (this.activeBackend === 'shared' && sharedI2pService.isRunning()) {
      // shared-i2p aktiv: Destination/B32 liefert der Client (ready-Event);
      // hier nichts überschreiben.
    } else if (samService.isSAMConnected() && !this.identity.samDestination) {
      try {
        const session = await samService.generateDestination();
        // SESSION CREATE needs the PRIVATE key (PRIV= from DEST GENERATE)
        this.identity.samDestination = session.privateKey;
        // Use the SAM-derived b32 address instead
        const samB32 = await samService.getB32Address();
        if (samB32) {
          this.identity.b32Address = samB32;
        }
      } catch (error) {
        logger.warn('[I2P] Failed to create SAM destination:', error);
      }
    } else if (samService.isSAMConnected()) {
      // We already have a SAM destination; just sync the b32 address from SAM
      try {
        const samB32 = await samService.getB32Address();
        if (samB32) {
          this.identity.b32Address = samB32;
        }
      } catch (error) {
        logger.warn('[I2P] Failed to read SAM b32:', error);
      }
    }

    this.notifyStatusChange();
    return this.identity;
  }

  /**
   * Restore identity from stored keys
   */
  async restoreIdentity(
    publicKeyB64: string,
    privateKeyB64: string,
    samDestination?: string,
    i2pAddress?: string,
    samDestinationPub?: string,
  ): Promise<I2PIdentity> {
    logger.log('[I2P] restoreIdentity called, samDestination present:', !!samDestination, 'i2pAddress present:', !!i2pAddress);
    const publicKey = tryBase64ToUint8Array(publicKeyB64);
    const privateKey = tryBase64ToUint8Array(privateKeyB64);

    // Defensive: a corrupted storage entry (e.g. an older build that
    // JSON-serialized a Uint8Array as {"0":1,"1":2,...}) breaks base64
    // decoding and would otherwise crash AppContext init. Fall back to a
    // freshly generated identity so the UI recovers — the peer must
    // re-import the new b32.
    if (!publicKey || !privateKey) {
      logger.warn('[I2P] restoreIdentity: stored keys are not valid base64 — regenerating identity');
      return this.generateIdentity();
    }

    // Use the stored I2P address (which should be the SAM b32) if available
    // Otherwise fall back to Ed25519-derived address for backwards compatibility
    const b32Address = i2pAddress || (toBase32(publicKey) + '.b32.i2p');
    logger.log('[I2P] Using b32 address:', b32Address.slice(0, 30) + '...');

    this.identity = {
      publicKey,
      privateKey,
      b32Address,
      samDestination,
      ...(samDestinationPub ? { samDestinationPub } : {}),
    };

    this.notifyStatusChange();
    return this.identity;
  }

  /**
   * Set SAM destination for the current identity.
   *
   * Defensive: if no identity exists yet (auto-onboarding race where
   * generateIdentity() and a SAM connect run interleaved and the identity
   * reference is lost), we lazily create a minimal identity from the SAM
   * destination's public key. Caller should still call restoreIdentity() or
   * generateIdentity() to populate the Ed25519 keypair.
   */
  setSamDestination(samDestination: string): void {
    if (!this.identity) {
      // No identity yet — create a minimal placeholder so the destination
      // is not silently dropped. generateIdentity() / restoreIdentity() will
      // overwrite this with the real Ed25519 keys.
      this.identity = {
        publicKey: new Uint8Array(32),
        privateKey: new Uint8Array(64),
        b32Address: '',
        samDestination,
      };
      logger.warn('[I2P] setSamDestination called without identity — created placeholder, caller must populate keys');
      this.notifyStatusChange();
      return;
    }
    this.identity.samDestination = samDestination;
    this.notifyStatusChange();
  }

  /** Öffentliche SAM-Destination ergänzen (Capacitor-Restore, T022). */
  setSamDestinationPub(samDestinationPub: string): void {
    if (this.identity) {
      this.identity.samDestinationPub = samDestinationPub;
    }
  }

  getIdentity(): I2PIdentity | null {
    return this.identity;
  }

  getAddress(): string | null {
    return this.identity?.b32Address || null;
  }

  getStatus(): I2PStatus {
    return this.currentStatus;
  }

  isReady(): boolean {
    return this.currentStatus.samConnected && this.identity !== null;
  }

  /**
   * Multi-device support
   */
  addOwnDevice(b32Address: string): void {
    this.ownDevices.add(b32Address);
  }

  isOwnDevice(b32Address: string): boolean {
    return this.ownDevices.has(b32Address);
  }

  /**
   * Connect to a peer via the ACTIVE transport.
   * Deduplicates concurrent calls for the same peer to prevent connect storms.
   *
   * @param opts.maxRetries retry budget handed down to the legacy SAM layer. Callers that
   *   poll on their own schedule (periodic status check) should pass 0 so a failed
   *   attempt returns immediately instead of occupying the peer slot for ~67 s.
   *   shared-i2p steuert das intern (ContactStreamCache + Backoff).
   */
  async connectToPeer(
    b32Address: string,
    publicKey?: Uint8Array,
    opts?: { maxRetries?: number }
  ): Promise<I2PPeer> {
    // If a connect is already in flight for this peer, piggyback on it
    const pending = this.pendingConnects.get(b32Address);
    if (pending) {
      logger.log(`[I2P] Connect already in flight for: ${b32Address.slice(0, 20)}`);
      return pending;
    }

    const connectPromise = this.doConnectToPeer(b32Address, publicKey, opts?.maxRetries);
    this.pendingConnects.set(b32Address, connectPromise);

    try {
      return await connectPromise;
    } finally {
      this.pendingConnects.delete(b32Address);
    }
  }

  private async doConnectToPeer(
    b32Address: string,
    publicKey?: Uint8Array,
    maxRetries = 3
  ): Promise<I2PPeer> {
    logger.log(`[I2P] Connecting to peer: ${b32Address.slice(0, 20)}...`);
    logger.log(`[I2P] Our address: ${this.getAddress()?.slice(0, 20)}..., leasesetPublished: ${this.currentStatus.leasesetPublished}`);

    if (!this.currentStatus.samConnected) {
      logger.warn('[I2P] Cannot connect - SAM not connected');
      throw new Error('I2P nicht verbunden. Starten Sie i2pd und sam-proxy.');
    }

    const existing = this.peers.get(b32Address);
    if (
      existing?.status === 'connected' &&
      (this.activeBackend === 'shared' || (existing.samStreamId != null && this.isStreamAlive(existing)))
    ) {
      logger.log('[I2P] Peer already connected:', b32Address.slice(0, 20));
      return existing;
    }

    const peer: I2PPeer = {
      b32Address,
      publicKey: publicKey || new Uint8Array(32),
      status: 'connecting',
      lastSeen: Date.now(),
      isOwnDevice: this.isOwnDevice(b32Address),
    };

    this.peers.set(b32Address, peer);

    try {
      if (this.activeBackend === 'shared') {
        // FR-003: genau eine Live-Verbindung je Kontakt — der Client
        // dedupliziert Dials und kümmert sich um NAMING/Backoff selbst.
        await sharedI2pService.connectPeer(b32Address);
        peer.samStreamId = undefined;
      } else if (this.activeBackend === 'plugin') {
        peer.samStreamId = await i2pPlugin.connectTo(b32Address, 60000, maxRetries);
      } else {
        peer.samStreamId = (await samService.connectTo(b32Address, maxRetries)).id;
      }
      peer.status = 'connected';
      peer.lastSeen = Date.now();
      logger.log('[I2P] Peer connected successfully:', b32Address.slice(0, 20));
    } catch (error) {
      logger.error('[I2P] Failed to connect to peer:', error);
      peer.status = 'disconnected';

      // Provide user-friendly error message
      const errorMessage = error instanceof Error ? error.message : String(error);
      if (errorMessage.includes('LeaseSet not found') || errorMessage.includes('CANT_REACH_PEER')) {
        throw new Error(
          'Peer nicht erreichbar. Mögliche Ursachen:\n' +
          '• Der andere Nutzer ist offline\n' +
          '• i2pd baut noch Verbindungen auf (1-3 Min warten)\n' +
          '• Falsche I2P-Adresse im Kontakt\n' +
          '• Firewall blockiert Verbindung',
          { cause: error }
        );
      }
      throw error;
    }

    return peer;
  }

  /**
   * Stream-Lebendigkeitsprüfung je Backend — `plugin`/`shared` verwalten
   * Streams im Plugin bzw. Client (kein Renderer-seitiges Socket-Wissen).
   */
  private isStreamAlive(peer?: I2PPeer): boolean {
    if (this.activeBackend === 'shared') return true;
    if (!peer?.samStreamId) return false;
    if (this.activeBackend === 'plugin') return true;
    return samService.isStreamOpen(peer.samStreamId);
  }

  /**
   * Send message to peer
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- message structure varies by type
  async sendMessage(to: string, message: any): Promise<boolean> {
    try {
      await this.sendMessageOrThrow(to, message);
      return true;
    } catch (error) {
      logger.error('[I2P] Failed to send message:', error);
      return false;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- message structure varies by type
  private async sendMessageOrThrow(to: string, message: any): Promise<void> {
    const payload = JSON.stringify(message);

    if (this.activeBackend === 'shared') {
      // Outbox-first: enqueue + sofortiger Drain; Auslieferung folgt via
      // Delivery-Events (queued→sent→acked, T041).
      await sharedI2pService.sendPayload(to, payload);
      return;
    }

    const peer = this.peers.get(to);
    const streamStillOpen = peer?.samStreamId != null && this.isStreamAlive(peer);
    if (!peer || peer.status !== 'connected' || !peer.samStreamId || !streamStillOpen) {
      if (peer) {
        peer.status = 'disconnected';
      }
      await this.connectToPeer(to);
      const updatedPeer = this.peers.get(to);
      if (!updatedPeer?.samStreamId || !this.isStreamAlive(updatedPeer)) {
        throw new Error('Peer nicht verbunden oder Stream nach Connect nicht offen');
      }
      await this.sendOnStream(updatedPeer.samStreamId, payload);
      return;
    }

    try {
      await this.sendOnStream(peer.samStreamId, payload);
    } catch (error) {
      logger.warn('[I2P] Send failed, attempting reconnect:', error);
      peer.status = 'disconnected';
      // Try reconnect + resend once
      try {
        await this.connectToPeer(to);
        const reconnectedPeer = this.peers.get(to);
        if (!reconnectedPeer?.samStreamId || !this.isStreamAlive(reconnectedPeer)) {
          throw new Error('Peer nicht verbunden nach Reconnect', { cause: error });
        }
        await this.sendOnStream(reconnectedPeer.samStreamId, payload);
      } catch (retryError) {
        console.error('[I2P] Failed to send message after reconnect:', retryError);
      }
    }
  }

  /** Einmaliger Stream-Send je Backend (plugin → IPC/nativ, sonst samService). */
  private async sendOnStream(streamId: number, payload: string): Promise<void> {
    if (this.activeBackend === 'plugin') {
      const sent = await i2pPlugin.send(streamId, payload);
      if (!sent) throw new Error('I2P-Plugin konnte Nachricht nicht senden');
      return;
    }
    await samService.send(streamId, payload);
  }

  /**
   * Send file to peer (chunked over I2P)
   */
  async sendFile(to: string, file: File): Promise<string> {
    // Validate file size (max 50MB)
    const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB in bytes
    if (file.size > MAX_FILE_SIZE) {
      throw new Error(`Datei zu groß. Maximale Größe: 50MB`);
    }

    const fileId = crypto.randomUUID();
    const chunkSize = 8192;
    const totalChunks = Math.ceil(file.size / chunkSize);

    const sendPart = async (part: string): Promise<void> => {
      if (this.activeBackend === 'shared') {
        await sharedI2pService.sendPayload(to, part);
        return;
      }
      const peer = this.peers.get(to);
      if (!peer?.samStreamId) {
        throw new Error('Peer nicht verbunden');
      }
      await this.sendOnStream(peer.samStreamId, part);
    };

    // Send file metadata
    await sendPart(JSON.stringify({
      type: 'file-offer',
      id: fileId,
      filename: file.name,
      mimeType: file.type,
      size: file.size,
      totalChunks,
    }));

    // Send chunks
    for (let i = 0; i < totalChunks; i++) {
      const start = i * chunkSize;
      const end = Math.min(start + chunkSize, file.size);
      const chunk = file.slice(start, end);
      const arrayBuffer = await chunk.arrayBuffer();

      await sendPart(JSON.stringify({
        type: 'file-chunk',
        id: fileId,
        chunkIndex: i,
        totalChunks,
        data: uint8ArrayToBase64(new Uint8Array(arrayBuffer)),
      }));

      // Small delay to avoid overwhelming I2P tunnels
      if (i < totalChunks - 1) {
        await new Promise(r => setTimeout(r, 50));
      }
    }

    // Send completion
    await sendPart(JSON.stringify({
      type: 'file-complete',
      id: fileId,
    }));

    return fileId;
  }

  /**
   * Event handlers
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- incoming messages have dynamic structure
  onMessage(handler: (from: string, message: any) => void): void {
    this.messageHandlers.push(handler);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- incoming messages have dynamic structure
  offMessage(handler: (from: string, message: any) => void): void {
    this.messageHandlers = this.messageHandlers.filter(h => h !== handler);
  }

  onStatusChange(handler: (status: I2PStatus) => void): void {
    this.statusHandlers.push(handler);
  }

  offStatusChange(handler: (status: I2PStatus) => void): void {
    this.statusHandlers = this.statusHandlers.filter(h => h !== handler);
  }

  /** T041: Store-Anbindung queued→sent→acked (AppContext registriert hier). */
  onDelivery(handler: (info: I2PDeliveryInfo) => void): void {
    this.deliveryHandlers.push(handler);
  }

  offDelivery(handler: (info: I2PDeliveryInfo) => void): void {
    this.deliveryHandlers = this.deliveryHandlers.filter(h => h !== handler);
  }

  private emitDelivery(info: I2PDeliveryInfo): void {
    for (const handler of [...this.deliveryHandlers]) {
      handler(info);
    }
  }

  private setupSAMListeners(): void {
    samService.onMessage((from, data) => {
      try {
        const message = JSON.parse(data);
        this.messageHandlers.forEach(handler => handler(from, message));
      } catch {
        this.messageHandlers.forEach(handler => handler(from, data));
      }
    });

    samService.onStream((stream) => {
      logger.log('[I2P] New incoming stream:', stream.id);
    });

    // When SAM auto-reconnects and restores the session, update our status
    // and restart the accept loop for the new session.
    samService.onReconnect(() => {
      logger.log('[I2P] SAM session restored after reconnect');
      this.currentStatus = {
        ...this.currentStatus,
        samConnected: true,
        samAvailable: true,
        error: undefined,
      };
      this.notifyStatusChange();
      samService.startAcceptLoop();
    });
  }

  /**
   * Poll i2pd web console to check if inbound tunnels are established
n   * This indicates the LeaseSet is published and we're reachable
   */
  private startTunnelCheck(): void {
    // Stop any existing check
    this.stopTunnelCheck();

    // Check every 5 seconds for up to 2 minutes
    let attempts = 0;
    const maxAttempts = 24; // 2 minutes

    this.tunnelCheckInterval = setInterval(async () => {
      attempts++;
      const ready = await this.checkTunnelsReady();

      if (ready) {
        logger.log('[I2P] Tunnels ready, LeaseSet published');
        this.currentStatus.leasesetPublished = true;
        this.stopTunnelCheck();
        this.notifyStatusChange();
      } else if (attempts >= maxAttempts) {
        logger.warn('[I2P] Tunnel check timeout - may need manual port forwarding');
        this.stopTunnelCheck();
      }
    }, 5000);
  }

  private stopTunnelCheck(): void {
    if (this.tunnelCheckInterval) {
      clearInterval(this.tunnelCheckInterval);
      this.tunnelCheckInterval = null;
    }
  }

  /**
   * Check i2pd web console API for tunnel status
   */
  private async checkTunnelsReady(): Promise<boolean> {
    try {
      const response = await fetch('http://127.0.0.1:7070/?page=i2p_tunnels_json', {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
      });

      if (!response.ok) return false;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const data = await response.json() as Record<string, any>;

      // Check if we have any inbound tunnels with 'established' status
      const inboundTunnels = data.inbound || [];
      const hasEstablishedInbound = inboundTunnels.some(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (t: any) => t.status === 'established' || t.status === 'building'
      );

      // Also check local destinations (SAM sessions should appear here)
      const localDests = data.destinations || [];
      const hasLocalDestination = localDests.length > 0;

      return hasEstablishedInbound && hasLocalDestination;
    } catch {
      // If we can't reach the API, assume we're in a restricted environment
      // Fall back to SAM connected status
      return this.currentStatus.samConnected;
    }
  }

  private notifyStatusChange(): void {
    this.statusHandlers.forEach(handler => handler(this.currentStatus));
  }

  getPeerStatus(b32Address: string): 'connected' | 'disconnected' | 'connecting' | 'unknown' {
    return this.peers.get(b32Address)?.status || 'unknown';
  }

  disconnectPeer(b32Address: string): void {
    // shared-i2p: Kontakt-Verbindung bleibt bestehen (FR-003) — nur der
    // Renderer-Peer-Eintrag wird gelöst; der Client verwaltet Streams selbst.
    this.peers.delete(b32Address);
  }

  getConnectedPeers(): string[] {
    return Array.from(this.peers.entries())
      .filter(([, p]) => p.status === 'connected')
      .map(([addr]) => addr);
  }

  exportIdentity(): { publicKey: string; privateKey: string; b32Address: string; samDestination?: string; samDestinationPub?: string } | null {
    if (!this.identity) return null;
    // CAUTION: exports private key material. Caller must handle securely.
    return {
      publicKey: uint8ArrayToBase64(this.identity.publicKey),
      privateKey: uint8ArrayToBase64(this.identity.privateKey),
      b32Address: this.identity.b32Address,
      samDestination: this.identity.samDestination,
      samDestinationPub: this.identity.samDestinationPub,
    };
  }

  disconnect(): void {
    if (this.identity) {
      // Zero private key bytes before dropping reference
      this.identity.privateKey.fill(0);
    }
    const wasShared = this.activeBackend === 'shared';
    this.identity = null;
    this.peers.clear();
    this.activeBackend = 'sambridge';
    samService.shutdown();
    if (wasShared) {
      void sharedI2pService.stop().catch(error => logger.warn('[I2P] shared-i2p stop failed:', error));
    }
    if (platformService.isAndroidNative()) {
      void i2pPlugin.disconnect().catch(error => logger.warn('[I2P] Plugin disconnect failed:', error));
    }
    // Electron Desktop path: tear down IPC listeners + ask main to close
    // the transport session. Order matters — unsubscribe first so we don't
    // observe a half-torn-down session.
    this.clearElectronI2pListeners();
    const electronI2p = getElectronI2P();
    if (electronI2p && !platformService.isAndroidNative()) {
      void electronI2p.i2pInvoke('disconnect').catch(error =>
        logger.warn('[I2P] Electron disconnect failed:', error),
      );
    }
    this.currentStatus = {
      samConnected: false,
      samAvailable: false,
      address: null,
    };
    this.notifyStatusChange();
  }
}

export const i2pService = new I2PService();
// DEV/TEST: global exposure for CDP-driven E2E tests
if (typeof window !== 'undefined') {
  (window as unknown as { __i2pDebug?: unknown }).__i2pDebug = i2pService;
}

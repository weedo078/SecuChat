/**
 * shared-i2p Backend für Spec 001 / T022 — geteilter SAM-v3.1-Client
 * (`@secuchat/shared-i2p`) als AKTIVER Transport im Renderer/PWA und — sobald
 * das native „SAM“-Plugin existiert — auf Android.
 *
 * Platform-Mapping (FR-002):
 *   - Android (Capacitor): natives „SAM“-Plugin via `createCapacitorAdapter`.
 *     Das Plugin führt den SAM-Handshake nativ aus (dokumentierte Abweichung,
 *     plan.md Complexity Tracking); Framing/Lifecycle/Backoff/Outbox/Acks
 *     laufen im geteilten TypeScript-Code. Solange das natives Plugin fehlt,
 *     meldet `hasCapacitorSamPlugin()` false und die App bleibt auf dem
 *     Legacy-I2CP-Pfad — der Wechsel ist damit automatisch.
 *   - Browser/PWA (und Electron-Renderer ohne IPC-Pfad): sam-proxy
 *     WebSocket-Bridge via `createWsAdapter` (identische Wire-Semantik wie
 *     der Legacy-`samService`, aber über den geteilten Client).
 *
 * Payload-Vertrag: `sendPayload()` nimmt den JSON-Payload der App opak entgegen
 * und verpackt ihn als NDJSON-Envelope (`msg`). Eingehende Envelopes liefern
 * `envelope.body` unverändert an die Message-Handler — App-seitig ändert sich
 * am Nachrichtenformat NICHTS, nur der Transport wird vereinheitlicht.
 *
 * T041: `sent`/`ack`/`send-failed`-Events des Clients werden zu
 * Delivery-Events mit App-Message-Id (aus `payload.id`) korreliert — der
 * Store fährt damit queued→sent→acked ohne Polling.
 *
 * Anonymität (Art. III): Logs nur mit Kurzformen; Payloads/Destinations
 * gehen nie in den Logger.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { SamClient } from '@secuchat/shared-i2p';
import { createLineTransport } from '@secuchat/shared-i2p';
import type { SamClientEvent, SamClientStatus, SamTransport } from '@secuchat/shared-i2p';
import { createWsAdapter } from '@secuchat/shared-i2p/adapters/ws';
import {
  createCapacitorAdapter,
  type CapacitorSamPlugin
} from '@secuchat/shared-i2p/adapters/capacitor';
import { logger } from '@/utils/logger';

export type SharedDeliveryState = 'sent' | 'acked' | 'failed';

export interface SharedDeliveryInfo {
  /** App-Message-Id (payload.id) — Envelope-Id als Fallback. */
  msgId: string;
  state: SharedDeliveryState;
}

export interface SharedStartOptions {
  /** SAM/sam-proxy host (Default 127.0.0.1). */
  samHost: string;
  /** SAM-Port (Android nativ: 7656) bzw. sam-proxy-Port (Browser: 7657). */
  samPort: number;
  /** Wiederhergestellte Identität (Art. IV: verschlüsselt durch die App). */
  destPrivB64?: string;
  destPubB64?: string;
  /** Android-nativer Pfad (Capacitor-Adapter statt WS-Bridge). */
  androidNative: boolean;
}

export interface SharedStartResult {
  b32: string;
  /** Frisch erzeugte Identität — die App MUSS sie verschlüsselt persistieren. */
  privB64?: string;
  pubB64?: string;
}

export interface SharedEventHandlers {
  /** body = payload string (envelope.body) — App parst JSON selbst. */
  onMessage: (from: string, body: string) => void;
  onDelivery: (info: SharedDeliveryInfo) => void;
  onStatus: (status: SamClientStatus, detail?: string) => void;
  onReady: (b32: string) => void;
}

/** Struktureller Typ des nativen „SAM“-Plugins (Parität zu samNative.ts). */
type NativeSamPlugin = CapacitorSamPlugin;

let nativePlugin: NativeSamPlugin | null = null;

/** True, wenn das native „SAM“-Plugin (Java) verfügbar ist (Android). */
export function hasCapacitorSamPlugin(): boolean {
  try {
    return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('SAM');
  } catch {
    return false;
  }
}

function getNativeSamPlugin(): NativeSamPlugin {
  if (!nativePlugin) {
    nativePlugin = registerPlugin<NativeSamPlugin>('SAM');
  }
  return nativePlugin;
}

/**
 * Extrahiert die App-Message-Id (`id`) aus dem Payload-JSON — nur für die
 * msg→ack-Korrelation (T041). Kein JSON → null (Envelope-Id bleibt Schlüssel).
 */
function extractAppMessageId(payload: string): string | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      'id' in parsed &&
      typeof (parsed as { id: unknown }).id === 'string'
    ) {
      return (parsed as { id: string }).id;
    }
  } catch {
    // Kein JSON — harmlos.
  }
  return null;
}

const READY_TIMEOUT_MS = 60_000;

class SharedI2pServiceImpl {
  private client: SamClient | null = null;
  private handlers: SharedEventHandlers | null = null;
  private freshIdentity: { privB64: string; pubB64: string } | null = null;
  private readyWaiters: Array<{ resolve: (b32: string) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }> = [];

  /** App-Message-Id je Envelope-Id (T041-Korrelation). */
  private readonly appIds = new Map<string, string>();

  async start(opts: SharedStartOptions): Promise<SharedStartResult> {
    // Idempotent: bestehenden Client weiterverwenden (Auto-Retry des
    // AppContext ruft initialize() regelmäßig auf).
    if (this.client) {
      await this.client.start();
      const b32 = await this.waitForReady();
      return { b32 };
    }

    const client = new SamClient({
      transport: this.buildTransport(opts),
      sessionId: 'securechat',
      destPrivB64: opts.destPrivB64,
      destPubB64: opts.destPubB64,
      onEvent: (event) => this.onClientEvent(event),
      log: (level, msg) => {
        // Art. III: nur Kurzformen — der Client loggt selbst keine
        // Destinations/Payloads, wir geben 1:1 an den App-Logger weiter.
        if (level === 'error') logger.error('[shared-i2p]', msg);
        else if (level === 'warn') logger.warn('[shared-i2p]', msg);
        else logger.log('[shared-i2p]', msg);
      },
    });
    this.client = client;
    this.freshIdentity = null;
    await client.start();
    const b32 = await this.waitForReady();
    // freshIdentity wird im Event-Callback gesetzt (await unterbricht das
    // TS-Narrowing nicht — bewusste Boxung über die lokale Kopie).
    const fresh = this.freshIdentity as { privB64: string; pubB64: string } | null;
    return {
      b32,
      // Nur gesetzt, wenn der Client in dieser Session eine NEUE Identität
      // erzeugt hat — die App muss sie verschlüsselt persistieren (Art. IV).
      privB64: fresh?.privB64,
      pubB64: fresh?.pubB64 ?? client.destinationB64 ?? undefined,
    };
  }

  async connectPeer(peer: string): Promise<void> {
    this.requireClient();
    await this.client!.connectPeer(peer);
  }

  /**
   * Queue + sofortiger Drain-Versuch (crash-safe, Outbox). Resolve nach dem
   * Enqueue — Auslieferung folgt via Delivery-Events (US2/US3).
   */
  async sendPayload(peer: string, payload: string): Promise<{ envelopeId: string; appId: string | null }> {
    this.requireClient();
    const envelopeId = await this.client!.send(peer, payload);
    const appId = extractAppMessageId(payload);
    if (appId) this.appIds.set(envelopeId, appId);
    return { envelopeId, appId };
  }

  async stop(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.handlers = null;
    this.appIds.clear();
    this.rejectReadyWaiters(new Error('shared-i2p gestoppt'));
    if (client) {
      await client.stop().catch(() => undefined);
    }
  }

  /** Registriert die App-Handler genau einmal (Re-Start überschreibt nicht). */
  setHandlers(handlers: SharedEventHandlers): void {
    this.handlers = handlers;
  }

  /** True, solange ein Client läuft (Re-Init-Decision in i2pService). */
  isRunning(): boolean {
    return this.client !== null;
  }

  private buildTransport(opts: SharedStartOptions): SamTransport {
    if (opts.androidNative) {
      // Natives „SAM“-Plugin führt den Handshake nativ aus; der geteilte
      // Client treibt alles darüber (Framing/Lifecycle/Backoff/Outbox).
      return createCapacitorAdapter({ plugin: getNativeSamPlugin(), host: opts.samHost, port: opts.samPort });
    }
    // Browser/PWA: sam-proxy WebSocket-Bridge (identische SAM-Semantik).
    const url = `ws://${opts.samHost}:${opts.samPort}`;
    return createLineTransport({ socketFactory: createWsAdapter({ url }) });
  }

  private onClientEvent(event: SamClientEvent): void {
    const handlers = this.handlers;
    switch (event.kind) {
      case 'status':
        handlers?.onStatus(event.status, event.detail);
        break;
      case 'ready':
        handlers?.onReady(event.b32);
        this.resolveReadyWaiters(event.b32);
        break;
      case 'message':
        handlers?.onMessage(event.from, event.envelope.body);
        break;
      case 'ack': {
        const appId = this.appIds.get(event.msgId);
        if (appId) this.appIds.delete(event.msgId);
        handlers?.onDelivery({ msgId: appId ?? event.msgId, state: 'acked' });
        break;
      }
      case 'sent': {
        const appIdSent = this.appIds.get(event.msgId);
        if (appIdSent) handlers?.onDelivery({ msgId: appIdSent, state: 'sent' });
        break;
      }
      case 'send-failed': {
        const appIdFail = this.appIds.get(event.msgId);
        if (appIdFail) handlers?.onDelivery({ msgId: appIdFail, state: 'failed' });
        break;
      }
      case 'destination-generated':
        this.freshIdentity = { privB64: event.privB64, pubB64: event.destB64 };
        break;
      case 'error':
        // Errors werden über die Status-Events transportiert (Art. III).
        break;
    }
  }

  private waitForReady(timeoutMs = READY_TIMEOUT_MS): Promise<string> {
    if (this.client?.status === 'ready' && this.client.destinationB32) {
      return Promise.resolve(this.client.destinationB32);
    }
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.readyWaiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.readyWaiters.splice(idx, 1);
        reject(new Error('shared-i2p: Session-Start hat zu lange gedauert'));
      }, timeoutMs);
      this.readyWaiters.push({ resolve, reject, timer });
    });
  }

  private resolveReadyWaiters(b32: string): void {
    for (const waiter of this.readyWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.resolve(b32);
    }
  }

  private rejectReadyWaiters(err: Error): void {
    for (const waiter of this.readyWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  }

  private requireClient(): void {
    if (!this.client) throw new Error('shared-i2p nicht gestartet');
  }
}

export const sharedI2pService = new SharedI2pServiceImpl();

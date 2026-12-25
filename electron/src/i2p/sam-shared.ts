import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promises as fs } from 'node:fs';
import * as net from 'node:net';
import { app } from 'electron';
import type {
  SamClient,
  SamClientEvent,
  SamClientStatus
} from '@secuchat/shared-i2p';
import type { createLineTransport } from '@secuchat/shared-i2p';
import type { createNodeAdapter } from '@secuchat/shared-i2p/adapters/node';

/**
 * SAM-Backend für Spec 001 / T023 — shared-i2p als AKTIVER Desktop-Pfad.
 *
 * Ersetzt die I2CP-Implementierung (i2p-plugin.ts) als Default und hält deren
 * IPC-Surface 1:1 ein (start / connectTo / acceptIncoming / send / close /
 * disconnect / getB32Address / isI2pAvailable + i2pStatus / i2pMessage /
 * i2pStreamConnected / i2pStreamClosed / i2pDelivery), damit Renderer und
 * preload unverändert bleiben — es wird nur die Implementierung im
 * Main-Prozess getauscht (Verfassung Art. II: genau eine Wire-Implementierung,
 * packages/shared-i2p).
 *
 * Wire-Format: Der Renderer schickt weiterhin seine JSON-Payloads (Daten sind
 * opak); dieses Plugin verpackt sie als NDJSON-Envelopes (`msg`) des shared
 * Clients und liefert `envelope.body` als i2pMessage zurück. Acks antwortet
 * der Client automatisch in-band (US3); Ack-/Send-Events werden als
 * `i2pDelivery`-Event an den Renderer weitergereicht (T041).
 *
 * Rückfallweg: `SECUCHAT_I2P_BACKEND=i2cp` aktiviert in main.ts wieder die
 * Legacy-I2CP-Implementierung (bleibt bis T050 bestehen, Spec 003).
 *
 * Anonymität (Art. III): hier werden keine Destinations/Payloads geloggt —
 * nur b32-Kurzformen über den `log`-Sink des Clients.
 */

// ─── shared-i2p Runtime (ESM-Dist) ───────────────────────────────────────────

/**
 * Typen des dynamisch geladenen ESM-Builds. Der Build entsteht aus
 * `packages/shared-i2p` via `npm run build:dist` (Pre-Hook in
 * electron/package.json); zur Laufzeit wird nur der `dist`-Ordner geladen
 * (electron-builder: extraResources "shared-i2p").
 */
interface SharedI2pModule {
  SamClient: typeof SamClient;
  createLineTransport: typeof createLineTransport;
}

/**
 * Node-Adapter — ein eigenes Modul.
 *
 * Der Index (index.js) ist bewusst plattformneutral: er exportiert den
 * Node-Adapter NICHT, weil er sonst node:net in den Web-/PWA-Bundle zöge.
 * Fuer den Electron-Main-Prozess ist der Adapter aber zwingend noetig — er
 * liefert den TCP-Socket fuer den SAM-Handshake.
 *
 * Vorher stand createNodeAdapter im SharedI2pModule-Interface (der Typ kam
 * aus einem type-only Import des Subpfads) und wurde zur Laufzeit aus
 * index.js gelesen. Der TypeScript-Typ taeuschte, weil das Modul per
 * `as unknown as` gecastet wurde: zur Laufzeit war der Wert undefined,
 * der SAM-Handshake lief nie an — die App meldete dauerhaft 'kein Router',
 * obwohl der Router bereit lauschte.
 */
interface SharedI2pNodeModule {
  createNodeAdapter: typeof createNodeAdapter;
}

let sharedModule: Promise<SharedI2pModule> | null = null;
let sharedNodeModule: Promise<SharedI2pNodeModule> | null = null;

/** Basisordner des shared-i2p (gepackt: resources/shared-i2p). */
function sharedDistBase(): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, 'shared-i2p');
  }
  // Dev: electron/dist/i2p/sam-shared.js → Repo-Root/packages/shared-i2p/dist
  return join(__dirname, '..', '..', '..', 'packages', 'shared-i2p', 'dist');
}

function sharedDistEntry(): string {
  return join(sharedDistBase(), 'index.js');
}

/**
 * Pfad zum Node-Adapter (Subpath-Export `adapters/node-adapter.js`).
 * Exportiert fuer den Regressionstest.
 */
export function sharedNodeAdapterEntry(): string {
  return join(sharedDistBase(), 'adapters', 'node-adapter.js');
}

async function loadSharedModule(): Promise<SharedI2pModule> {
  if (!sharedModule) {
    sharedModule = (async () => {
      const entry = sharedDistEntry();
      // Electron ≥ 28: CJS-Main kann ESM per dynamischem import() laden.
      const mod = (await import(pathToFileURL(entry).href)) as unknown as SharedI2pModule;
      if (typeof mod.SamClient !== 'function' || typeof mod.createLineTransport !== 'function') {
        throw new Error(
          'shared-i2p dist ist nicht gebaut — bitte "npm run build" im electron-Ordner ' +
          'ausführen (Pre-Hook baut packages/shared-i2p/dist).',
        );
      }
      return mod;
    })();
  }
  return sharedModule;
}

/**
 * Laedt den Node-Adapter aus dem Subpath-Export. Fehlt er, gibt es einen
 * klaren Fehler statt 'createNodeAdapter is not a function'.
 */
async function loadSharedNodeModule(): Promise<SharedI2pNodeModule> {
  if (!sharedNodeModule) {
    sharedNodeModule = (async () => {
      const entry = sharedNodeAdapterEntry();
      const mod = (await import(pathToFileURL(entry).href)) as unknown as SharedI2pNodeModule;
      if (typeof mod.createNodeAdapter !== 'function') {
        throw new Error(
          'shared-i2p Node-Adapter fehlt: ' +
            entry +
            ' — bitte "npm run build:dist" in packages/shared-i2p ausfuehren.',
        );
      }
      return mod;
    })();
  }
  return sharedNodeModule;
}

// ─── Konstanten ──────────────────────────────────────────────────────────────

/** SAM v3.1 endpoint of the local router (i2pd / Java I2P with SAM enabled). */
const SAM_HOST = '127.0.0.1';
const SAM_PORT = 7656;

/** Ring-Buffer-Kapazität — identische Semantik wie I2PPlugin (Bootstrap-Race). */
const BUFFER_CAPACITY = 64;

/** Probe-/Retry-Schedule wie I2PPlugin (Router-Boot ~55 s abfedern). */
const AVAILABILITY_TIMEOUT_MS = 2_000;
const AVAILABILITY_RETRY_DELAYS_MS: readonly number[] = [0, 3_000, 7_000, 15_000, 30_000];

/** Warten auf den ersten `ready`-Status nach start(). */
const START_READY_TIMEOUT_MS = 60_000;

/** SAM-Identität (priv destination, base64) im userData-Ordner. */
const IDENTITY_FILE = 'sam_identity.b64';

interface BufferedEvent {
  name: string;
  data: Record<string, unknown>;
}

interface ReadyWaiter {
  resolve: (b32: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface SendJob {
  streamId: number;
  /** App-Message-Id aus der Renderer-Payload (T041-Korrelation), falls parsebar. */
  appId: string | null;
}

/**
 * Extrahiert die App-Message-Id (`id`) aus der Renderer-Payload, ohne die
 * Payload selbst zu interpretieren — nur für das msg→ack-Korrelations-Event
 * (T041). Kein JSON → null (Envelope-Id bleibt dann Korrelationsschlüssel).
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
    // Kein JSON (z. B. Ping-Rohdaten) — harmlos.
  }
  return null;
}

/**
 * Aktiviertes shared-i2p-Backend im Main-Prozess. Singleton wie I2PPlugin;
 * gleiche IPC-Surface, gleiches Ring-Buffer-Verhalten, gleiche Überlebens-
 * regeln über mehrere Connect-Zyklen (Instance wird nie zurückgesetzt).
 */
export class SamSharedPlugin {
  private static instance: SamSharedPlugin | null = null;

  private client: SamClient | null = null;

  /** Shim-Stream-Ids für die IPC-Surface → Peer-Adresse (b32 oder b64). */
  private readonly streamPeers = new Map<number, string>();
  /** Virtuelle Stream-Id je Peer für inbound i2pMessage-Events (Renderer-kompatibel). */
  private readonly inboundStreamIds = new Map<string, number>();
  private nextStreamId = 1;

  /** Envelope-Id → Send-Kontext (T041-Delivery-Events). */
  private readonly sendJobs = new Map<string, SendJob>();

  private readonly eventBuffers = new Map<string, BufferedEvent[]>();
  private readonly activeListeners = new Map<string, Set<(data: unknown) => void>>();
  private readonly primedEvents = new Set<string>();
  private readonly readyWaiters: ReadyWaiter[] = [];

  private lastB32: string | null = null;

  private constructor() {}

  static getInstance(): SamSharedPlugin {
    if (!SamSharedPlugin.instance) {
      SamSharedPlugin.instance = new SamSharedPlugin();
    }
    return SamSharedPlugin.instance;
  }

  // ─── IPC-Surface (identisch zu I2PPlugin) ─────────────────────────────

  async start(opts: { host?: string; port?: number; nickname?: string }): Promise<{ b32Address: string }> {
    const host = opts.host ?? SAM_HOST;
    // Renderer/Main schicken historisch den I2CP-Port (7654) mit — das SAM-
    // Backend mappt auf den SAM-Port (7656). Ein explizit abweichender Port
    // wird respektiert (Dev-Setup mit zweitem Router).
    const port = opts.port === 7654 ? SAM_PORT : opts.port ?? SAM_PORT;
    const nickname = opts.nickname ?? 'SecuChat';

    if (this.client) {
      // Idempotenter Re-Start (Auto-Retry des Renderers): bestehenden Client
      // weiterverwenden — client.start() ist intern idempotent.
      await this.client.start();
      const b32 = await this.waitForReady();
      return { b32Address: b32 };
    }

    const mod = await loadSharedModule();
    const nodeMod = await loadSharedNodeModule();
    const identityPrivB64 = await this.loadIdentity();

    const client = new mod.SamClient({
      transport: mod.createLineTransport({
        socketFactory: nodeMod.createNodeAdapter({ host, port }),
      }),
      sessionId: nickname,
      destPrivB64: identityPrivB64 ?? undefined,
      onEvent: (event) => this.onClientEvent(event),
      log: (level, msg) => {
        const line = `[SamShared] ${msg}`;
        if (level === 'error') console.error(line);
        else if (level === 'warn') console.warn(line);
        else console.log(line);
      },
    });
    this.client = client;

    // Recovery-Load der eingebauten Outbox ist in start() enthalten.
    await client.start();
    const b32 = await this.waitForReady();
    return { b32Address: b32 };
  }

  async connectTo(opts: { destination: string }): Promise<{ streamId: number }> {
    this.requireClient();
    // FR-003: genau eine Live-Verbindung je Kontakt — der Client dedupliziert
    // gleichzeitige Dials; b32/b64 normalisiert connectPeer selbst.
    await this.client!.connectPeer(opts.destination);
    const streamId = this.nextStreamId++;
    this.streamPeers.set(streamId, opts.destination);
    this.emitOrBuffer('i2pStreamConnected', { streamId, peerDestination: opts.destination });
    return { streamId };
  }

  async acceptIncoming(): Promise<void> {
    // No-op: der Accept-Loop läuft im SamClient (US3, Auto-Ack in-band).
  }

  async send(opts: { streamId: number; data: string }): Promise<{ success: boolean }> {
    this.requireClient();
    const peer = this.streamPeers.get(opts.streamId);
    if (!peer) {
      return { success: false };
    }
    const envelopeId = await this.client!.send(peer, opts.data);
    this.sendJobs.set(envelopeId, {
      streamId: opts.streamId,
      appId: extractAppMessageId(opts.data),
    });
    return { success: true };
  }

  async close(opts: { streamId: number; reason?: string }): Promise<{ success: boolean }> {
    void opts.reason;
    // Nur den Shim-Mapping-Eintrag lösen — die Kontakt-Verbindung bleibt
    // bestehen (FR-003); der Client verwaltet Streams selbstständig.
    this.streamPeers.delete(opts.streamId);
    return { success: true };
  }

  async disconnect(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.streamPeers.clear();
    this.inboundStreamIds.clear();
    this.sendJobs.clear();
    this.rejectReadyWaiters(new Error('SAM backend disconnected'));
    if (client) {
      try {
        await client.stop();
      } catch (error) {
        console.error('[SamShared] disconnect: client stop failed:', error);
      }
    }
    this.emitOrBuffer('i2pStatus', { connected: false });
  }

  async getB32Address(): Promise<{ b32Address: string }> {
    if (!this.client || !this.client.destinationB32) throw new Error('not started');
    return { b32Address: this.client.destinationB32 };
  }

  async isI2pAvailable(): Promise<{ available: boolean }> {
    // Gleiche Retry-Kurve wie I2PPlugin.isI2pAvailable, aber gegen den
    // SAM-Port (7656) — ein Router, der noch bootet, sieht nicht aus wie
    // "kein Router installiert".
    for (const delayMs of AVAILABILITY_RETRY_DELAYS_MS) {
      if (delayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      }
      const { available } = await this.probeSamOnce();
      if (available) return { available: true };
    }
    return { available: false };
  }

  private probeSamOnce(): Promise<{ available: boolean }> {
    return new Promise((resolve) => {
      const socket = net.connect(SAM_PORT, SAM_HOST);
      const timeout = setTimeout(() => {
        socket.destroy();
        resolve({ available: false });
      }, AVAILABILITY_TIMEOUT_MS);
      socket.once('connect', () => {
        clearTimeout(timeout);
        socket.destroy();
        resolve({ available: true });
      });
      socket.once('error', () => {
        clearTimeout(timeout);
        resolve({ available: false });
      });
    });
  }

  // ─── Event-Registrierung (Renderer-Surface) ───────────────────────────

  // Signatur identisch zu I2PPlugin.onI2pStatus — der Fehler-Text geht als
  // `error`-Feld mit aufs Wire, die typisierte Surface bleibt schmal.
  onI2pStatus(cb: (data: { connected: boolean; b32Address?: string }) => void): () => void {
    return this.registerEvent('i2pStatus', cb);
  }

  onI2pMessage(
    cb: (data: { streamId: number; data: string; peerDestination?: string; type?: string }) => void,
  ): () => void {
    return this.registerEvent('i2pMessage', cb);
  }

  onI2pStreamConnected(
    cb: (data: { streamId: number; peerDestination: string; type?: string }) => void,
  ): () => void {
    return this.registerEvent('i2pStreamConnected', cb);
  }

  onI2pStreamClosed(cb: (data: { streamId: number; reason: string }) => void): () => void {
    return this.registerEvent('i2pStreamClosed', cb);
  }

  /** T041: Auslieferungs-/Ack-Events für queued→sent→acked im Renderer-Store. */
  onI2pDelivery(
    cb: (data: { msgId: string; envelopeId: string; state: 'sent' | 'acked' | 'failed' }) => void,
  ): () => void {
    return this.registerEvent('i2pDelivery', cb);
  }

  // ─── Client-Event-Mapping ─────────────────────────────────────────────

  private onClientEvent(event: SamClientEvent): void {
    switch (event.kind) {
      case 'status':
        this.handleStatusEvent(event.status, event.detail);
        break;
      case 'ready':
        this.lastB32 = event.b32;
        this.resolveReadyWaiters(event.b32);
        this.emitOrBuffer('i2pStatus', { connected: true, b32Address: event.b32 });
        break;
      case 'destination-generated':
        // Frische Identität — persistieren, damit der b32 über Neustarts
        // stabil bleibt (Nur-erster-Gewinnt, Parität zum Legacy-Store).
        void this.saveIdentity(event.privB64).catch((error) => {
          console.error('[SamShared] identity persist failed:', error);
        });
        break;
      case 'message':
        this.emitOrBuffer('i2pMessage', {
          streamId: this.virtualStreamIdFor(event.from),
          data: event.envelope.body,
          peerDestination: event.from,
        });
        break;
      case 'ack': {
        const job = this.sendJobs.get(event.msgId);
        if (job) this.sendJobs.delete(event.msgId);
        this.emitOrBuffer('i2pDelivery', {
          envelopeId: event.msgId,
          msgId: job?.appId ?? event.msgId,
          state: 'acked',
        });
        break;
      }
      case 'sent': {
        const jobSent = this.sendJobs.get(event.msgId);
        if (jobSent?.appId) {
          this.emitOrBuffer('i2pDelivery', {
            envelopeId: event.msgId,
            msgId: jobSent.appId,
            state: 'sent',
          });
        }
        break;
      }
      case 'send-failed': {
        const jobFail = this.sendJobs.get(event.msgId);
        if (jobFail?.appId) {
          this.emitOrBuffer('i2pDelivery', {
            envelopeId: event.msgId,
            msgId: jobFail.appId,
            state: 'failed',
          });
        }
        // Outbox behält den Auftrag — der Client retryt mit gedeckeltem
        // Backoff (US2); hier kein zusätzliches Retry.
        break;
      }
      case 'error':
        // Diagnose-Events verwerfen — Details stecken in den Status-Events
        // (Art. III: keine Payloads/Destinations in Logs).
        break;
    }
  }

  private handleStatusEvent(status: SamClientStatus, detail?: string): void {
    if (status === 'offline') {
      this.rejectReadyWaiters(new Error(detail ?? 'I2P-Router (SAM) nicht erreichbar'));
      this.emitOrBuffer('i2pStatus', {
        connected: false,
        error: detail ?? 'I2P-Router nicht erreichbar',
      });
      return;
    }
    // initializing/reconnecting/ready → "verbunden"-Semantik für den Renderer;
    // der Client treibt Reconnect/Poll selbst (US2).
    this.emitOrBuffer('i2pStatus', {
      connected: true,
      ...(this.lastB32 ? { b32Address: this.lastB32 } : {}),
    });
  }

  // ─── Ready-Koordination ───────────────────────────────────────────────

  private waitForReady(timeoutMs = START_READY_TIMEOUT_MS): Promise<string> {
    if (this.lastB32 && this.client?.status === 'ready') {
      return Promise.resolve(this.lastB32);
    }
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.readyWaiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.readyWaiters.splice(idx, 1);
        reject(new Error('I2P session start timed out (SAM)'));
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

  // ─── Identität (SAM-Format, userData/sam_identity.b64) ────────────────

  private identityPath(): string {
    return join(app.getPath('userData'), IDENTITY_FILE);
  }

  private async loadIdentity(): Promise<string | null> {
    try {
      const raw = (await fs.readFile(this.identityPath(), 'utf8')).trim();
      return raw.length > 0 ? raw : null;
    } catch {
      return null;
    }
  }

  private async saveIdentity(privB64: string): Promise<void> {
    // Nur schreiben, wenn noch keine Identität existiert — das erste
    // destination-generated gewinnt (Parität zum Legacy-Store).
    const existing = await this.loadIdentity();
    if (existing) return;
    await fs.writeFile(this.identityPath(), privB64, 'utf8');
    console.log('[SamShared] SAM-Identität persistiert (b32 folgt mit ready).');
  }

  // ─── Ring-Buffer (identische Semantik wie I2PPlugin) ─────────────────

  private registerEvent(eventName: string, cb: (data: never) => void): () => void {
    const wrapped = cb as unknown as (data: unknown) => void;
    let listeners = this.activeListeners.get(eventName);
    if (!listeners) {
      listeners = new Set();
      this.activeListeners.set(eventName, listeners);
    }
    listeners.add(wrapped);
    if (!this.primedEvents.has(eventName)) {
      this.primedEvents.add(eventName);
      this.drainBuffer(eventName);
    }
    return () => {
      this.activeListeners.get(eventName)?.delete(wrapped);
    };
  }

  private emitOrBuffer(eventName: string, data: Record<string, unknown>): void {
    let buffer = this.eventBuffers.get(eventName);
    if (!buffer) {
      buffer = [];
      this.eventBuffers.set(eventName, buffer);
    }
    if (buffer.length >= BUFFER_CAPACITY) {
      buffer.shift();
    }
    buffer.push({ name: eventName, data });
    this.fireListeners(eventName, data);
  }

  private fireListeners(eventName: string, data: unknown): void {
    const listeners = this.activeListeners.get(eventName);
    if (!listeners) return;
    for (const cb of [...listeners]) {
      cb(data);
    }
  }

  private drainBuffer(eventName: string): void {
    const buffer = this.eventBuffers.get(eventName);
    if (!buffer) return;
    while (buffer.length > 0) {
      const ev = buffer.shift()!;
      this.fireListeners(ev.name, ev.data);
    }
  }

  // ─── Helfer ───────────────────────────────────────────────────────────

  private requireClient(): void {
    if (!this.client) throw new Error('not started');
  }

  /** Stabile virtuelle Stream-Id je Peer für inbound Events (Renderer-kompatibel). */
  private virtualStreamIdFor(peerB32: string): number {
    const existing = this.inboundStreamIds.get(peerB32);
    if (existing !== undefined) return existing;
    const id = this.nextStreamId++;
    this.inboundStreamIds.set(peerB32, id);
    return id;
  }
}

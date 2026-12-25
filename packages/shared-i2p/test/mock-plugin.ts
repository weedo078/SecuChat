/**
 * Mock des nativen Capacitor-Plugins "SAM" (Android-Pfad) — ein gemeinsamer
 * "Daemon" liefert mehreren Plugin-Instanzen die i2pd-Semantik:
 * connect/generateDestination/createSession/connectTo/startAccepting/send/
 * closeStream/publishLeaseSet + Events (message, streamConnected,
 * streamClosed, error, samStatus). Damit läuft die identische Wire-Suite
 * gegen den Capacitor-Adapter (US1, Spec 001).
 */

import type {
  CapacitorSamPlugin,
  CapacitorSamPluginEvent
} from '../src/adapters/capacitor-adapter.js';
import { i2pStyleB64, b32FromDestB64 } from './mock-router.js';

interface NativeStream {
  id: number;
  fromB32: string;
  toB32: string;
  /** 'dialer' = initiierende Seite, 'acceptor' = annehmende Seite. */
  side: 'dialer' | 'acceptor';
  closed: boolean;
}

interface DaemonSession {
  nickname: string;
  pubB64: string;
  privB64: string;
  b32: string;
  accepting: boolean;
  owner: MockPlugin;
  nextStreamId: number;
}

class NativeSamDaemon {
  readonly sessions = new Map<string, DaemonSession>(); // nickname → session
  readonly streams = new Map<number, NativeStream>();
  down = false;
  leaseSetPublishes = 0;
  lastSignatureType: string | null = null;
  private seq = 1;
  /** Globaler Stream-ID-Zähler — wie im echten Plugin (keine Kollisionen). */
  private streamSeq = 1;

  connect(plugin: MockPlugin, config: { host?: string; port?: number; enabled?: boolean }): { connected: boolean; error?: string } {
    if (this.down || config.enabled === false) return { connected: false, error: 'daemon offline' };
    plugin.connected = true;
    return { connected: true };
  }

  async generateDestination(plugin: MockPlugin, options: { signatureType?: string }): Promise<{
    success: boolean;
    publicKey?: string;
    privateKey?: string;
    error?: string;
  }> {
    void plugin;
    this.lastSignatureType = options.signatureType ?? null;
    // Realistische Ed25519-Destinationsgröße (~384 Bytes) → b32-Heuristik greift.
    const pub = i2pStyleB64(crypto.getRandomValues(new Uint8Array(384)));
    const priv = i2pStyleB64(crypto.getRandomValues(new Uint8Array(384)));
    const b32 = await b32Of(pub);
    plugin.knownKeys.set(priv, { pub, b32 });
    return { success: true, publicKey: pub, privateKey: priv };
  }

  createSession(plugin: MockPlugin, options: { nickname: string; privateKey?: string }): { success: boolean; error?: string } {
    if (this.down) return { success: false, error: 'daemon offline' };
    const existing = this.sessions.get(options.nickname);
    // Wie i2pd: Session-IDs sind pro Router eindeutig → DUPLICATE_ID.
    if (existing) return { success: false, error: 'DUPLICATE_ID' };
    const keys = options.privateKey ? plugin.knownKeys.get(options.privateKey) : undefined;
    const pub = keys?.pub ?? i2pStyleB64(crypto.getRandomValues(new Uint8Array(384)));
    const b32 = keys?.b32 ?? '';
    this.sessions.set(options.nickname, {
      nickname: options.nickname,
      pubB64: pub,
      privB64: options.privateKey ?? '',
      b32,
      accepting: false,
      owner: plugin,
      nextStreamId: 1
    });
    return { success: true };
  }

  connectTo(plugin: MockPlugin, options: { destination: string; timeout?: number }): { success: boolean; streamId?: number; error?: string } {
    void options.timeout;
    if (this.down) return { success: false, error: 'daemon offline' };
    const source = this.mySession(plugin);
    if (!source) return { success: false, error: 'INVALID_ID' };
    const target = [...this.sessions.values()].find((s) => s.pubB64 === options.destination);
    if (!target) return { success: false, error: 'CANT_REACH_PEER' };
    if (!target.accepting) {
      // i2pd: Ziel hatte nie akzeptiert → LeaseSet lazy/unsichtbar.
      return { success: false, error: 'LeaseSet not found' };
    }
    const outId = this.streamSeq++;
    const inId = this.streamSeq++;
    this.streams.set(outId, { id: outId, fromB32: source.nickname, toB32: target.nickname, side: 'dialer', closed: false });
    this.streams.set(inId, { id: inId, fromB32: source.nickname, toB32: target.nickname, side: 'acceptor', closed: false });
    plugin.emitEvent({ peerDestination: target.pubB64, streamId: outId, timestamp: Date.now() });
    target.owner.emitEvent({ peerDestination: source.pubB64, streamId: inId, timestamp: Date.now() });
    return { success: true, streamId: outId };
  }

  startAccepting(plugin: MockPlugin, options: { nickname: string }): { success: boolean; error?: string } {
    const session = this.sessions.get(options.nickname);
    if (!session || session.owner !== plugin) return { success: false, error: 'INVALID_ID' };
    session.accepting = true;
    return { success: true };
  }

  send(plugin: MockPlugin, options: { streamId: number; data: string }): { success: boolean; bytesSent?: number; error?: string } {
    const stream = this.streams.get(options.streamId);
    if (!stream || stream.closed) return { success: false, error: 'INVALID_ID' };
    const source = this.mySession(plugin);
    if (!source) return { success: false, error: 'INVALID_ID' };
    // Peer = das andere Ende DESSELBEN Stream-Paars (andere Seite).
    const peer = [...this.streams.values()].find(
      (s) => s.id !== options.streamId && s.side !== stream.side && s.fromB32 === stream.fromB32 && s.toB32 === stream.toB32
    );
    if (!peer || peer.closed) return { success: false, error: 'INVALID_ID' };
    const targetNickname = peer.side === 'dialer' ? peer.fromB32 : peer.toB32;
    const target = [...this.sessions.values()].find((s) => s.nickname === targetNickname);
    if (!target) return { success: false, error: 'INVALID_ID' };
    queueMicrotask(() => {
      target.owner.emitEvent({
        from: source.pubB64,
        data: options.data,
        streamId: peer.id,
        timestamp: Date.now()
      });
    });
    return { success: true, bytesSent: options.data.length };
  }

  closeStream(options: { streamId: number }): { success: boolean; error?: string } {
    const stream = this.streams.get(options.streamId);
    if (!stream) return { success: false, error: 'INVALID_ID' };
    stream.closed = true;
    const peer = [...this.streams.values()].find(
      (s) => s.id !== options.streamId && s.side !== stream.side && s.fromB32 === stream.fromB32 && s.toB32 === stream.toB32
    );
    if (peer && !peer.closed) {
      peer.closed = true;
      const targetNickname = peer.side === 'dialer' ? peer.fromB32 : peer.toB32;
      const target = [...this.sessions.values()].find((s) => s.nickname === targetNickname);
      target?.owner.emitEvent({ streamId: peer.id, reason: 'peer closed', timestamp: Date.now() });
    }
    return { success: true };
  }

  publishLeaseSet(): { success: boolean; raw?: string } {
    this.leaseSetPublishes++;
    return { success: true, raw: 'RESULT=OK' };
  }

  setDown(down: boolean): void {
    if (this.down === down) return;
    this.down = down;
    // Router-Neustart = frischer Prozess: Sessions/Streams sind weg.
    const owners = [...this.sessions.values()].map((s) => s.owner);
    this.sessions.clear();
    this.streams.clear();
    for (const owner of owners) {
      owner.emitEvent({ status: down ? 'disconnected' : 'connected', timestamp: Date.now() });
    }
  }

  private mySession(plugin: MockPlugin): DaemonSession | null {
    for (const session of this.sessions.values()) {
      if (session.owner === plugin) return session;
    }
    return null;
  }
}

async function b32Of(pubB64: string): Promise<string> {
  // Wie i2pd/Client: SHA-256 über die dekodierten Destination-Bytes → Base32.
  return b32FromDestB64(pubB64);
}

export class MockPlugin implements CapacitorSamPlugin {
  readonly knownKeys = new Map<string, { pub: string; b32: string }>();
  /** b32 → pubB64 registry provided to the fixture for setLookup(). */
  readonly b32Index = new Map<string, string>();
  connected = false;
  private readonly listeners = new Map<string, Set<(event: CapacitorSamPluginEvent) => void>>();

  constructor(readonly daemon: NativeSamDaemon) {}

  emitEvent(event: CapacitorSamPluginEvent): void {
    queueMicrotask(() => {
      for (const listener of this.listeners.get(kindOf(event)) ?? []) {
        listener(event);
      }
    });
  }

  async connect(config: { host?: string; port?: number; enabled?: boolean }): Promise<{ connected: boolean; error?: string }> {
    return this.daemon.connect(this, config);
  }

  async disconnect(): Promise<{ disconnected: boolean }> {
    this.connected = false;
    return { disconnected: true };
  }

  async isConnected(): Promise<{ connected: boolean; sessionActive?: boolean }> {
    // Native-Verhalten: der Plugin-Socket lebt, solange der Router läuft —
    // unabhängig davon, wer zuletzt connect() gerufen hat.
    return { connected: !this.daemon.down };
  }

  async generateDestination(options: { signatureType?: string }): Promise<{
    success: boolean;
    publicKey?: string;
    privateKey?: string;
    error?: string;
  }> {
    return this.daemon.generateDestination(this, options);
  }

  async createSession(options: { nickname: string; privateKey?: string }): Promise<{ success: boolean; error?: string }> {
    const res = this.daemon.createSession(this, options);
    if (res.success && options.privateKey) {
      const keys = this.knownKeys.get(options.privateKey);
      if (keys) this.b32Index.set(keys.b32, keys.pub);
    }
    return res;
  }

  async connectTo(options: { destination: string; timeout?: number }): Promise<{ success: boolean; streamId?: number; error?: string }> {
    return this.daemon.connectTo(this, options);
  }

  async startAccepting(options: { nickname: string }): Promise<{ success: boolean; error?: string }> {
    return this.daemon.startAccepting(this, options);
  }

  async send(options: { streamId: number; data: string }): Promise<{ success: boolean; bytesSent?: number; error?: string }> {
    return this.daemon.send(this, options);
  }

  async closeStream(options: { streamId: number }): Promise<{ success: boolean; error?: string }> {
    return this.daemon.closeStream(options);
  }

  async publishLeaseSet(): Promise<{ success: boolean; raw?: string }> {
    return this.daemon.publishLeaseSet();
  }

  async addListener(
    eventName: string,
    listener: (event: CapacitorSamPluginEvent) => void
  ): Promise<{ remove(): Promise<void> }> {
    const set = this.listeners.get(eventName) ?? new Set();
    set.add(listener);
    this.listeners.set(eventName, set);
    return {
      remove: async () => {
        set.delete(listener);
      }
    };
  }

  async removeAllListeners(): Promise<void> {
    this.listeners.clear();
  }
}

function kindOf(event: CapacitorSamPluginEvent): string {
  if (event.streamId !== undefined && event.reason !== undefined) return 'streamClosed';
  if (event.streamId !== undefined && event.peerDestination !== undefined) return 'streamConnected';
  if (event.data !== undefined) return 'message';
  if (event.error !== undefined) return 'error';
  return 'samStatus';
}

export function createMockPluginPair(): { a: MockPlugin; b: MockPlugin; daemon: NativeSamDaemon } {
  const daemon = new NativeSamDaemon();
  return { a: new MockPlugin(daemon), b: new MockPlugin(daemon), daemon };
}

export { NativeSamDaemon };

/**
 * Capacitor adapter (T021 / FR-002) — Android via the existing native
 * Capacitor plugin "SAM" (app/src/services/samNative.ts registers it).
 *
 * Documented deviation (plan.md Complexity Tracking): the plugin performs the
 * SAM handshake natively (Java); this transport maps the plugin's session ops
 * onto the shared {@link SamTransport} surface. Everything above the transport
 * (framing, session lifecycle, backoff, outbox, acks) is this package's shared
 * code — one TypeScript stack for all platforms.
 *
 * Retryable errors mirror samNative.ts: INVALID_ID / CANT_REACH_PEER /
 * "LeaseSet not found" are transient (tunnels build 1–10 min).
 */

import type {
  Bytes,
  CreateSessionOptions,
  DestGenerateOptions,
  DuplexSocket,
  HelloReply,
  HelloRequestOptions,
  NamingReply,
  SamTransport,
  SessionStatus,
  StreamAcceptOptions,
  StreamConnectOptions,
  StreamConn,
  TransportName,
  Unsubscribe
} from './contract.js';
import { SamError, SamProtocolError, SamUnsupportedError, RouterOfflineError } from '../sam/types.js';

/** Structural subset of the native "SAM" plugin (see app/src/services/samNative.ts). */
export interface CapacitorSamPlugin {
  connect(config: { host?: string; port?: number; enabled?: boolean }): Promise<{ connected: boolean; error?: string }>;
  disconnect(): Promise<{ disconnected: boolean }>;
  isConnected(): Promise<{ connected: boolean; sessionActive?: boolean }>;
  generateDestination(options: { signatureType?: string }): Promise<{
    success: boolean;
    publicKey?: string;
    privateKey?: string;
    error?: string;
  }>;
  createSession(options: { nickname: string; privateKey?: string }): Promise<{ success: boolean; error?: string }>;
  connectTo(options: { destination: string; timeout?: number }): Promise<{ success: boolean; streamId?: number; error?: string }>;
  startAccepting(options: { nickname: string }): Promise<{ success: boolean; error?: string }>;
  send(options: { streamId: number; data: string }): Promise<{ success: boolean; bytesSent?: number; error?: string }>;
  closeStream(options: { streamId: number }): Promise<{ success: boolean; error?: string }>;
  publishLeaseSet(options?: Record<string, never>): Promise<{ success: boolean; raw?: string }>;
  addListener(
    eventName: string,
    listener: (event: CapacitorSamPluginEvent) => void
  ): Promise<{ remove(): Promise<void> }>;
  removeAllListeners(): Promise<void>;
}

export interface CapacitorSamPluginEvent {
  from?: string;
  data?: string;
  peerDestination?: string;
  streamId?: number;
  error?: string;
  errorCode?: string;
  status?: string;
  reason?: string;
  timestamp?: number;
}

export interface CapacitorAdapterOptions {
  /** The registered plugin instance (e.g. the object from registerPlugin('SAM')). */
  plugin: CapacitorSamPlugin;
  host?: string;
  port?: number;
  /** Signature type id; spec 001 mandates `7`. */
  signatureType?: string;
  connectTimeoutMs?: number;
}

const RETRYABLE_PATTERNS: Record<string, string> = {
  INVALID_ID: 'INVALID_ID',
  CANT_REACH_PEER: 'CANT_REACH_PEER',
  'LeaseSet not found': 'NO_LEASESET'
};

function pluginResultError(result?: string): SamError {
  const raw = result ?? '';
  let code = 'I2P_ERROR';
  for (const [pattern, mapped] of Object.entries(RETRYABLE_PATTERNS)) {
    if (raw.includes(pattern)) {
      code = mapped;
      break;
    }
  }
  if (code === 'I2P_ERROR') {
    const upper = raw.toUpperCase();
    if (['INVALID_ID', 'CANT_REACH_PEER', 'NO_LEASESET', 'TIMEOUT', 'DUPLICATE_ID'].includes(upper)) code = upper;
  }
  return new SamError(code, `native SAM op failed: ${raw || 'unknown'}`);
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * DuplexSocket backed by a native plugin stream id. `feed()` is the inbound
 * data path — the plugin's `message` events push bytes into it, listeners of
 * the public StreamConn receive them.
 */
interface PluginSocket extends DuplexSocket {
  readonly streamId: number;
  peerB32?: string;
  peerB64?: string;
  readonly inbound: boolean;
  feed(chunk: Bytes): void;
  markEnded(): void;
}

export function createCapacitorAdapter(opts: CapacitorAdapterOptions): SamTransport {
  const plugin = opts.plugin;
  const port = opts.port ?? 7656;
  const host = opts.host ?? '127.0.0.1';
  const signatureType = opts.signatureType ?? '7';
  const connectTimeoutMs = opts.connectTimeoutMs ?? 60_000;

  const name: TransportName = 'capacitor';

  let closed = false;
  let lastPubB64: string | null = null;
  let sessionId: string | null = null;
  let acceptingStarted = false;

  const brokenListeners: Array<(err?: Error) => void> = [];
  const pendingAccepts: Array<PluginSocket> = []; // inbound conns not yet handed out
  const waitingAccepts: Array<(conn: StreamConn) => void> = []; // armed streamAccept() calls
  const sockets = new Map<number, PluginSocket>();
  const listenerHandles: Array<{ remove(): Promise<void> }> = [];
  let listenersAttached = false;

  const markBroken = (err?: Error): void => {
    if (closed) return;
    for (const l of [...brokenListeners]) l(err);
  };

  const buildSocket = (
    streamId: number,
    meta: { inbound: boolean; peerB32?: string; peerB64?: string }
  ): PluginSocket => {
    let ended = false;
    const dataListeners = new Set<(chunk: Bytes) => void>();
    const endListeners: Array<() => void> = [];
    const errorListeners = new Set<(err: Error) => void>();
    const socket: PluginSocket = {
      streamId,
      inbound: meta.inbound,
      peerB32: meta.peerB32,
      peerB64: meta.peerB64,
      markEnded() {
        if (ended) return;
        ended = true;
        sockets.delete(streamId);
        for (const l of [...endListeners]) l();
      },
      feed(chunk: Bytes) {
        if (ended) return;
        for (const l of [...dataListeners]) l(chunk);
      },
      write(data) {
        if (ended) throw new Error('native stream already closed');
        const text = typeof data === 'string' ? data : decoder.decode(data);
        void plugin
          .send({ streamId, data: text })
          .then((res) => {
            if (!res.success) {
              const err = new Error(res.error ?? 'native send failed');
              for (const l of [...errorListeners]) l(err);
              socket.markEnded();
            }
          })
          .catch(() => socket.markEnded());
      },
      end() {
        socket.markEnded();
        void plugin.closeStream({ streamId }).catch(() => undefined);
      },
      destroy() {
        socket.markEnded();
        void plugin.closeStream({ streamId }).catch(() => undefined);
      },
      onData(listener) {
        dataListeners.add(listener);
        return () => dataListeners.delete(listener);
      },
      onEnd(listener) {
        if (ended) {
          queueMicrotask(listener);
          return () => undefined;
        }
        endListeners.push(listener);
        return () => {
          const idx = endListeners.indexOf(listener);
          if (idx >= 0) endListeners.splice(idx, 1);
        };
      },
      onError(listener) {
        errorListeners.add(listener);
        return () => errorListeners.delete(listener);
      }
    };
    sockets.set(streamId, socket);
    return socket;
  };

  const feedData = (streamId: number, text: string): void => {
    const socket = sockets.get(streamId);
    if (socket) socket.feed(encoder.encode(text));
  };

  const queueInbound = (streamId: number, from: string | undefined): PluginSocket => {
    const socket = buildSocket(streamId, { inbound: true, peerB32: from });
    pendingAccepts.push(socket);
    tryHandOutInbound();
    return socket;
  };

  const tryHandOutInbound = (): void => {
    while (pendingAccepts.length > 0 && waitingAccepts.length > 0) {
      const socket = pendingAccepts.shift();
      const resolve = waitingAccepts.shift();
      if (socket && resolve) resolve(socket as unknown as StreamConn);
    }
  };

  const handleInboundEvent = (streamId: number, from: string | undefined, firstData: string | null): void => {
    const existing = sockets.get(streamId);
    if (existing) {
      if (firstData !== null) feedData(streamId, firstData);
      return;
    }
    const socket = queueInbound(streamId, from);
    if (firstData !== null) feedData(streamId, firstData);
  };

  const attachListeners = async (): Promise<void> => {
    if (listenersAttached) return;
    listenersAttached = true;
    try {
      listenerHandles.push(
        await plugin.addListener('message', (event) => {
          if (event.streamId === undefined || typeof event.data !== 'string') return;
          if (!sockets.has(event.streamId)) {
            handleInboundEvent(event.streamId, event.from, event.data);
          } else {
            feedData(event.streamId, event.data);
          }
        })
      );
      listenerHandles.push(
        await plugin.addListener('streamConnected', (event) => {
          if (event.streamId === undefined) return;
          if (!sockets.has(event.streamId)) {
            handleInboundEvent(event.streamId, event.peerDestination, null);
          }
        })
      );
      listenerHandles.push(
        await plugin.addListener('streamClosed', (event) => {
          if (event.streamId === undefined) return;
          sockets.get(event.streamId)?.markEnded();
        })
      );
      listenerHandles.push(
        await plugin.addListener('error', (event) => {
          if (event.streamId !== undefined) {
            sockets.get(event.streamId)?.markEnded();
            return;
          }
          markBroken(new Error(event.error ?? 'native SAM error'));
        })
      );
      listenerHandles.push(
        await plugin.addListener('samStatus', (event) => {
          if (event.status === 'disconnected') markBroken(new RouterOfflineError());
        })
      );
    } catch (err) {
      listenersAttached = false;
      throw err;
    }
  };

  // Idempotenter Lazy-Attach an jedem Einstiegspunkt — der Client ruft
  // hello() auf dem Fresh-Identity-Pfad nicht auf.
  const ensureListeners = attachListeners;

  const fail = (res: { success: boolean; error?: string }): void => {
    if (!res.success) throw pluginResultError(res.error);
  };

  const ensureAccepting = async (): Promise<void> => {
    await ensureListeners();
    if (acceptingStarted || !sessionId) return;
    const res = await plugin.startAccepting({ nickname: sessionId });
    if (!res.success) throw pluginResultError(res.error);
    acceptingStarted = true;
  };

  return {
    name,

    async probe(): Promise<boolean> {
      if (closed) return false;
      try {
        const res = await plugin.isConnected();
        return Boolean(res.connected);
      } catch {
        return false;
      }
    },

    async hello(_helloOpts: HelloRequestOptions = {}): Promise<HelloReply> {
      // The native plugin performs HELLO VERSION + TCP setup in connect().
      const res = await plugin.connect({ host, port, enabled: true });
      await ensureListeners();
      if (!res.connected) {
        throw new RouterOfflineError(res.error ?? 'native SAM connect failed');
      }
      return { version: '3.1', kv: { RESULT: 'OK', VERSION: '3.1' } };
    },

    async destGenerate(genOpts: DestGenerateOptions = {}) {
      await ensureListeners();
      const res = await plugin.generateDestination({ signatureType: genOpts.signatureType ?? signatureType });
      fail(res);
      if (!res.publicKey || !res.privateKey) {
        throw new SamProtocolError('native generateDestination missing keys');
      }
      lastPubB64 = res.publicKey;
      return { pubB64: res.publicKey, privB64: res.privateKey, kv: { RESULT: 'OK' } };
    },

    async createSession(createOpts: CreateSessionOptions): Promise<SessionStatus> {
      await ensureListeners();
      const res = await plugin.createSession({ nickname: createOpts.id, privateKey: createOpts.destPrivB64 });
      fail(res);
      sessionId = createOpts.id;
      acceptingStarted = false;
      const pub = createOpts.destPubB64 ?? lastPubB64;
      if (!pub) {
        throw new SamProtocolError('capacitor createSession requires destPubB64 or a prior destGenerate');
      }
      await ensureAccepting().catch(() => undefined);
      return { id: createOpts.id, destB64: pub, kv: { RESULT: 'OK', DEST: pub } };
    },

    async namingLookup(_name: string): Promise<NamingReply> {
      // The native plugin exposes no NAMING LOOKUP; the app resolves contacts
      // from its encrypted store via SamClient.setLookup().
      throw new SamUnsupportedError('naming lookup unavailable on capacitor transport — inject a lookup');
    },

    async streamConnect(connectOpts: StreamConnectOptions): Promise<StreamConn> {
      await ensureListeners();
      if (!sessionId) throw new SamProtocolError('capacitor streamConnect before createSession');
      const res = await plugin.connectTo({
        destination: connectOpts.destB64,
        timeout: connectOpts.timeoutMs ?? connectTimeoutMs
      });
      if (!res.success || res.streamId === undefined) {
        throw pluginResultError(res.error);
      }
      const socket = buildSocket(res.streamId, { inbound: false });
      return socket as unknown as StreamConn;
    },

    async streamAccept(_acceptOpts: StreamAcceptOptions = {}): Promise<StreamConn> {
      await ensureAccepting();
      if (pendingAccepts.length > 0) {
        const socket = pendingAccepts.shift();
        if (socket) return socket as unknown as StreamConn;
      }
      return new Promise<StreamConn>((resolve) => {
        // Waits for the plugin's streamConnected/message events. Connectivity
        // loss surfaces via onBroken (samStatus/error), which drives the
        // client's reconnect — no eager reject here, it would race legit waits.
        waitingAccepts.push(resolve);
        tryHandOutInbound();
      });
    },

    async publishLeaseSet(): Promise<boolean> {
      try {
        const res = await plugin.publishLeaseSet({});
        return Boolean(res.success);
      } catch {
        return false;
      }
    },

    onBroken(listener: (err?: Error) => void): Unsubscribe {
      brokenListeners.push(listener);
      return () => {
        const idx = brokenListeners.indexOf(listener);
        if (idx >= 0) brokenListeners.splice(idx, 1);
      };
    },

    async close(): Promise<void> {
      closed = true;
      sessionId = null;
      acceptingStarted = false;
      for (const socket of [...sockets.values()]) socket.markEnded();
      for (const handle of listenerHandles) {
        await handle.remove().catch(() => undefined);
      }
      listenerHandles.length = 0;
      listenersAttached = false;
      for (const l of [...brokenListeners]) l(undefined);
      await plugin.disconnect().catch(() => undefined);
    }
  };
}

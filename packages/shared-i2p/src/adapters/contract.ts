/**
 * Adapter contract (FR-002) — the ONLY platform boundary of SecuChat's I2P stack.
 *
 * Constitution Art. II (protocol parity): the SAM v3.1 wire protocol lives ONCE,
 * inside this package. Platform adapters adapt sockets only:
 *   - `node-adapter.ts`       → Electron/CI (Node `net`)
 *   - `capacitor-adapter.ts`  → Android (native Capacitor plugin "SAM")
 *   - `ws-adapter.ts`         → Web/PWA fallback (sam-proxy WebSocket bridge)
 *
 * Anonymity (Art. III): nothing in this layer logs destinations or payloads.
 */

/** UTF-8 byte chunk. Node's `Buffer` satisfies this type. */
export type Bytes = Uint8Array;

export type Unsubscribe = () => void;

export interface DuplexSocket {
  write(data: Bytes | string): void;
  /** Graceful close (flush, then FIN). */
  end(): void;
  /** Hard close. */
  destroy(err?: Error): void;
  onData(listener: (chunk: Bytes) => void): Unsubscribe;
  /** Remote closed / stream finished. Fires at most once. */
  onEnd(listener: () => void): Unsubscribe;
  onError(listener: (err: Error) => void): Unsubscribe;
}

export interface OpenSocketOptions {
  /** Connect timeout. Adapter defaults apply when omitted. */
  timeoutMs?: number;
}

export interface AvailabilityProbe {
  /**
   * Cheap reachability probe of the SAM port.
   * MUST resolve `false` (never reject) when the router is unreachable
   * (ECONNREFUSED / timeout) so the client can show "Router offline".
   */
  probe(opts?: OpenSocketOptions): Promise<boolean>;
}

/**
 * Raw line-oriented SAM primitive (control + per-stream sockets).
 * Adapters with raw socket access (node, ws, in-memory tests) implement this;
 * `createLineTransport()` lifts it into a full {@link SamTransport} using the
 * ONE shared wire implementation.
 */
export interface RawSocketFactory extends AvailabilityProbe {
  /** One fresh connection to the SAM bridge (control or per-stream socket). */
  openSocket(opts?: OpenSocketOptions): Promise<DuplexSocket>;
}

export interface StreamConn extends DuplexSocket {
  readonly streamId: number;
  /** Peer destination, SAM base64 form. Known on the accept side; optional otherwise. */
  readonly peerB64?: string;
  /** Peer b32 address if already known (adapter-dependent). */
  readonly peerB32?: string;
}

export interface HelloRequestOptions {
  min?: string;
  max?: string;
}

export interface DestGenerateOptions {
  /** SAM signature type id. Spec 001 mandates `7` (Ed25519). */
  signatureType?: string;
}

export interface CreateSessionOptions {
  /** SAM session id (nickname), e.g. `securechat`. */
  id: string;
  /** SAM private destination, base64. Persisted encrypted by the app (Art. IV). */
  destPrivB64: string;
  /**
   * Public destination if already known (restored identity). The line transport
   * ignores it (the router echoes it in SESSION STATUS); the capacitor adapter
   * needs it because the native plugin does not return it on createSession.
   */
  destPubB64?: string;
  /** Extra SAM session options (e.g. `i2cp.leaseSetEncType`). */
  options?: Record<string, string>;
}

export interface StreamConnectOptions {
  /** Peer destination, base64 (from naming lookup / contact store). */
  destB64: string;
  timeoutMs?: number;
}

export interface StreamAcceptOptions {
  timeoutMs?: number;
}

export type TransportName = 'line' | 'capacitor';

import type { DestReply, HelloReply, NamingReply, SessionStatus } from '../sam/types.js';
export type { DestReply, HelloReply, NamingReply, SessionStatus, SamKv, SamResultCode } from '../sam/types.js';

/**
 * Semantic SAM surface consumed by `SamClient`.
 *
 * Line-oriented transports (node/ws/in-memory) get it via `createLineTransport()`
 * (shared wire code); the capacitor transport implements it on top of the native
 * plugin which performs the SAM handshake natively (documented deviation,
 * plan.md Complexity Tracking; the chat-side protocol stack below the transport
 * — framing, session lifecycle, backoff, outbox, acks — is still this package).
 */
export interface SamTransport extends AvailabilityProbe {
  readonly name: TransportName;
  hello(opts?: HelloRequestOptions): Promise<HelloReply>;
  destGenerate(opts?: DestGenerateOptions): Promise<DestReply>;
  createSession(opts: CreateSessionOptions): Promise<SessionStatus>;
  /** Resolves a b32 (or other SAM name) to a destination, base64. */
  namingLookup(name: string): Promise<NamingReply>;
  streamConnect(opts: StreamConnectOptions): Promise<StreamConn>;
  /**
   * Arms exactly ONE inbound stream; the promise resolves when a peer connects.
   * Call again after the previous connection ended (re-arming loop).
   */
  streamAccept(opts?: StreamAcceptOptions): Promise<StreamConn>;
  /**
   * i2pd LeaseSet workaround: i2pd publishes the LeaseSet lazily on the first
   * CONNECT, so passive peers (never initiating) stay invisible. Best effort —
   * implementations MUST NOT throw. Absent transport support → `false`.
   */
  publishLeaseSet?(): Promise<boolean>;
  /**
   * Fires when the transport's control plane broke (socket death, session
   * invalid). `SamClient` reacts by tearing down streams and reconnecting.
   */
  onBroken(listener: (err?: Error) => void): Unsubscribe;
  /** Tears down all adapter-owned sockets/state. Idempotent. */
  close(): Promise<void>;
}

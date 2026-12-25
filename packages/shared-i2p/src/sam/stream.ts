/**
 * SAM stream handling (T014 / FR-003): STREAM CONNECT/ACCEPT over per-stream
 * sockets (SAM v3 semantics — one fresh socket per stream, session identified
 * by ID=), plus a one-connection-per-contact cache.
 *
 * In SAM v3 a stream socket is a NEW TCP connection to the SAM port whose first
 * line is `STREAM CONNECT|ACCEPT ID=<session> ...`. The router answers with
 * `STREAM STATUS RESULT=...`; after that the raw bytes flow (NDJSON envelopes).
 * On ACCEPT with SILENT=false the router additionally sends the peer's
 * destination (base64, one line) before the first peer byte.
 */

import type { Bytes, DuplexSocket, RawSocketFactory, StreamConn } from '../adapters/contract.js';
import { encodeLine, LineParser } from './parser.js';
import { buildHelloLine } from './hello.js';
import { SamError, SamProtocolError, expectOk, parseSamLine, isRetryableSamResult } from './types.js';

const DEFAULT_DIAL_TIMEOUT_MS = 30_000;

export interface StreamFactoryOptions {
  socketFactory: RawSocketFactory;
  sessionId: string;
  dialTimeoutMs?: number;
}

export class SamStreamFactory {
  private readonly opts: StreamFactoryOptions;

  constructor(opts: StreamFactoryOptions) {
    this.opts = opts;
  }

  /** Opens a fresh stream socket and performs the CONNECT dance. */
  async connect(destB64: string, timeoutMs = this.opts.dialTimeoutMs ?? DEFAULT_DIAL_TIMEOUT_MS): Promise<StreamConn> {
    const socket = await this.opts.socketFactory.openSocket({ timeoutMs });
    return connectOverSocket(socket, this.opts.sessionId, destB64, timeoutMs);
  }

  /**
   * Opens a fresh stream socket, arms STREAM ACCEPT (SILENT=false) and waits
   * until a peer connects. Resolves with the connection incl. peer destination.
   */
  async accept(timeoutMs = this.opts.dialTimeoutMs ?? DEFAULT_DIAL_TIMEOUT_MS): Promise<StreamConn> {
    const socket = await this.opts.socketFactory.openSocket({ timeoutMs });
    return acceptOverSocket(socket, this.opts.sessionId, timeoutMs);
  }
}

/**
 * i2pd verlangt auf JEDEM neuen SAM-Socket zuerst den HELLO-Handshake
 * (SAMBridge::HandleAccept -> ReceiveHandshake, i2pd 2.59.0): ohne ihn
 * schliesst der Router den Socket sofort. Ein Stream-Socket ist laut SAM v3
 * eine eigene TCP-Verbindung — also ein eigener HELLO.
 */
async function helloStreamSocket(socket: DuplexSocket, reader: LineReader, timeoutMs: number): Promise<void> {
  socket.write(encodeLine(buildHelloLine()));
  const line = await reader.next(timeoutMs);
  if (line === null) throw new SamProtocolError('stream socket closed before HELLO reply');
  const reply = parseSamLine(line);
  if (reply.kind !== 'HELLO REPLY') {
    throw new SamProtocolError(`expected HELLO REPLY, got: ${reply.kind}`);
  }
  const result = reply.kv['RESULT'];
  if (result !== 'OK') {
    throw new SamError(result ?? 'NOVERSION', `stream socket HELLO failed: ${result ?? 'no RESULT'}`, reply.kv);
  }
}

/** CONNECT dance over an already-open socket (shared by line + tcp-mock paths). */
export async function connectOverSocket(
  socket: DuplexSocket,
  sessionId: string,
  destB64: string,
  timeoutMs: number
): Promise<StreamConn> {
  const reader = new LineReader(socket);
  await helloStreamSocket(socket, reader, timeoutMs);
  socket.write(encodeLine(`STREAM CONNECT ID=${sessionId} DESTINATION=${destB64}`));
  const line = await reader.next(timeoutMs);
  if (line === null) throw new SamProtocolError('stream socket closed before reply');
  expectOk(parseSamLine(line), 'STREAM CONNECT');
  return finishRawConn(socket, reader, { peerB64: parseSamLine(line).kv['DESTINATION'] });
}

/** ACCEPT dance over an already-open socket. */
export async function acceptOverSocket(
  socket: DuplexSocket,
  sessionId: string,
  timeoutMs: number
): Promise<StreamConn> {
  const reader = new LineReader(socket);
  await helloStreamSocket(socket, reader, timeoutMs);
  socket.write(encodeLine(`STREAM ACCEPT ID=${sessionId} SILENT=false`));
  const status = await reader.next(timeoutMs);
  if (status === null) throw new SamProtocolError('stream socket closed before reply');
  expectOk(parseSamLine(status), 'STREAM ACCEPT');
  // With SILENT=false the router sends the connecting peer's destination as the
  // next line before any peer data.
  const destLine = await reader.next(timeoutMs);
  if (destLine === null) {
    throw new SamProtocolError('router closed accept socket before peer destination');
  }
  return finishRawConn(socket, reader, { peerB64: destLine });
}

/**
 * Switches a post-handshake socket into raw mode. Bytes already buffered in
 * the reader (complete lines + partial tail) are replayed into the conn so
 * in-flight peer data is never lost.
 */
function finishRawConn(
  socket: DuplexSocket,
  reader: LineReader,
  meta: { streamId?: number; peerB64?: string; peerB32?: string }
): StreamConn {
  const pending = reader.takePending();
  reader.dispose();
  return makeRawConn(socket, { ...meta, initialBytes: pending });
}

/**
 * Persistent line reader over one socket. Unlike one-shot reads it keeps the
 * parser buffer (and its subscription) across `next()` calls — SAM answers can
 * arrive in the same TCP segment as later data, and bytes between two `next()`
 * calls must never be dropped.
 */
export class LineReader {
  private readonly parser = new LineParser();
  private pending: string[] = [];
  private waiter: {
    resolve: (line: string | null) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private ended = false;
  private disposed = false;
  private readonly offs: Array<() => void>;

  constructor(socket: DuplexSocket) {
    const offData = socket.onData((chunk: Bytes) => {
      let lines: string[];
      try {
        lines = this.parser.push(chunk);
      } catch (err) {
        this.fail(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      if (lines.length > 0) this.pending.push(...lines);
      this.flushWaiter();
    });
    const offEnd = socket.onEnd(() => {
      this.ended = true;
      const tail = this.parser.flush();
      if (tail) this.pending.push(tail);
      this.flushWaiter();
    });
    const offError = socket.onError((err) => this.fail(err));
    this.offs = [offData, offEnd, offError];
  }

  /** Next complete line; `null` on clean EOF. Rejects on timeout/error. */
  next(timeoutMs: number): Promise<string | null> {
    if (this.disposed) return Promise.reject(new SamProtocolError('reader disposed'));
    const buffered = this.pending.shift();
    if (buffered !== undefined) return Promise.resolve(buffered);
    if (this.ended) return Promise.resolve(null);
    return new Promise<string | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter) {
          this.waiter = null;
          reject(new SamError('TIMEOUT', `line read timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.waiter = { resolve, reject, timer };
    });
  }

  private flushWaiter(): void {
    const waiter = this.waiter;
    if (!waiter) return;
    const line = this.pending.shift();
    if (line !== undefined) {
      this.waiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve(line);
      return;
    }
    if (this.ended) {
      this.waiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
  }

  private fail(err: Error): void {
    const waiter = this.waiter;
    this.waiter = null;
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  }

  /** Raw bytes not consumed as lines yet (partial tail + unconsumed lines). */
  takePending(): Bytes {
    const parts: Bytes[] = [];
    for (const line of this.pending) {
      parts.push(encodeLine(line));
    }
    this.pending = [];
    const tail = this.parser.drainBuffered();
    if (tail.length > 0) parts.push(tail);
    if (parts.length === 0) return new Uint8Array(0);
    const total = parts.reduce((sum, p) => sum + p.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.length;
    }
    return out;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.offs) off();
  }
}

/** Wraps a raw post-handshake socket into a StreamConn. */
export function makeRawConn(
  socket: DuplexSocket,
  meta: { streamId?: number; peerB64?: string; peerB32?: string; initialBytes?: Bytes } = {}
): StreamConn {
  let ended = false;
  let initialFlushed = false;
  const initialBytes = meta.initialBytes;
  const endListeners: Array<() => void> = [];
  const markEnded = () => {
    if (ended) return;
    ended = true;
    for (const l of [...endListeners]) l();
  };
  const offEnd = socket.onEnd(markEnded);
  return {
    streamId: meta.streamId ?? 0,
    peerB64: meta.peerB64,
    peerB32: meta.peerB32,
    write: (data: Bytes | string) => socket.write(data),
    end: () => socket.end(),
    destroy: (err?: Error) => {
      offEnd();
      socket.destroy(err);
    },
    onData: (l) => {
      // Replay handshake-window bytes to the first consumer exactly once.
      if (initialBytes && initialBytes.length > 0 && !initialFlushed) {
        initialFlushed = true;
        const chunk = initialBytes.slice();
        queueMicrotask(() => {
          if (!ended) l(chunk);
        });
      }
      return socket.onData(l);
    },
    onEnd: (l) => {
      if (ended) {
        queueMicrotask(l);
        return () => undefined;
      }
      endListeners.push(l);
      return () => {
        const idx = endListeners.indexOf(l);
        if (idx >= 0) endListeners.splice(idx, 1);
      };
    },
    onError: (l) => socket.onError(l)
  };
}

// ---------------------------------------------------------------------------
// One connection per contact (FR-003)
// ---------------------------------------------------------------------------

export interface ContactStreamCacheOptions {
  /** Dials a raw stream to a destination (base64). */
  dial: (destB64: string) => Promise<StreamConn>;
  /** Resolves peer name (b32) → destination (base64). */
  lookup: (peer: string) => Promise<string>;
  /** Connection is dropped when older than this (lease churn); default 10 min. */
  maxAgeMs?: number;
  now?: () => number;
}

interface CacheEntry {
  conn: StreamConn;
  createdAt: number;
}

/** Caches exactly one live outbound stream per contact (b32). */
export class ContactStreamCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<StreamConn>>();

  private readonly opts: ContactStreamCacheOptions;

  constructor(opts: ContactStreamCacheOptions) {
    this.opts = opts;
  }

  async get(peerB32: string): Promise<StreamConn> {
    const existing = this.entries.get(peerB32);
    if (existing) {
      if (this.isExpired(existing.createdAt)) {
        this.evict(peerB32);
      } else {
        return existing.conn;
      }
    }
    const pending = this.inFlight.get(peerB32);
    if (pending) return pending;

    const now = this.opts.now ?? Date.now;
    const dial = (async () => {
      const destB64 = await this.opts.lookup(peerB32);
      const conn = await this.opts.dial(destB64);
      const entry: CacheEntry = { conn, createdAt: now() };
      // Only invalidate while this exact connection is still the cached one —
      // a stale end event must not drop a freshly dialed replacement.
      conn.onEnd(() => {
        if (this.entries.get(peerB32) === entry) this.entries.delete(peerB32);
      });
      this.entries.set(peerB32, entry);
      return conn;
    })();
    this.inFlight.set(peerB32, dial);
    try {
      return await dial;
    } catch (err) {
      if (this.inFlight.get(peerB32) === dial) this.inFlight.delete(peerB32);
      throw err;
    } finally {
      this.inFlight.delete(peerB32);
    }
  }

  /** Drops the cached connection (e.g. after a send failure) without closing in-flight dials. */
  evict(peerB32: string): void {
    const entry = this.entries.get(peerB32);
    if (!entry) return;
    this.entries.delete(peerB32);
    try {
      entry.conn.destroy();
    } catch {
      /* already gone */
    }
  }

  clear(): void {
    for (const key of [...this.entries.keys()]) this.evict(key);
  }

  get size(): number {
    return this.entries.size;
  }

  private isExpired(createdAt: number): boolean {
    const maxAgeMs = this.opts.maxAgeMs ?? 10 * 60_000;
    return (this.opts.now ?? Date.now)() - createdAt > maxAgeMs;
  }
}

export { isRetryableSamError };
function isRetryableSamError(err: unknown): boolean {
  const result = (err as { result?: unknown } | null)?.result;
  return typeof result === 'string' && isRetryableSamResult(result);
}

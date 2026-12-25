/**
 * Node adapter (T020 / FR-002) — Electron main process and CI.
 * Wraps Node `net` sockets into the adapter contract.
 */

import * as net from 'node:net';
import type {
  Bytes,
  DuplexSocket,
  OpenSocketOptions,
  RawSocketFactory,
  StreamConn,
  Unsubscribe
} from './contract.js';
import { makeRawConn } from '../sam/stream.js';

export interface NodeAdapterOptions {
  /** SAM host. Default 127.0.0.1 — never expose SAM beyond localhost. */
  host?: string;
  /** SAM port (fixed 7656 for SAM v3.1). */
  port?: number;
  connectTimeoutMs?: number;
}

export const SAM_HOST_DEFAULT = '127.0.0.1';
export const SAM_PORT = 7656;

/** Wraps a Node socket into the adapter-contract DuplexSocket. */
export function wrapNetSocket(sock: net.Socket): DuplexSocket {
  let ended = false;
  const endListeners: Array<() => void> = [];
  const dataListeners = new Set<(chunk: Bytes) => void>();
  const errorListeners = new Set<(err: Error) => void>();
  /**
   * Chunks arriving before a consumer subscribed. The raw socket has a
   * permanent 'data' listener, so without buffering, bytes between
   * SAM-handshake end and framer attach would be lost.
   */
  const pendingChunks: Bytes[] = [];

  const markEnded = () => {
    if (ended) return;
    ended = true;
    for (const l of [...endListeners]) l();
  };

  sock.on('data', (chunk: Buffer) => {
    const bytes = new Uint8Array(chunk);
    if (dataListeners.size === 0) {
      pendingChunks.push(bytes);
      return;
    }
    for (const l of [...dataListeners]) l(bytes);
  });
  sock.on('end', markEnded);
  sock.on('close', markEnded);
  sock.on('error', (err: Error) => {
    markEnded();
    for (const l of [...errorListeners]) l(err);
  });

  return {
    write(data) {
      if (ended) throw new Error('socket already closed');
      sock.write(typeof data === 'string' ? Buffer.from(data, 'utf-8') : Buffer.from(data));
    },
    end: () => sock.end(),
    destroy: (err?: Error) => sock.destroy(err ?? undefined),
    onData(listener) {
      dataListeners.add(listener);
      if (pendingChunks.length > 0) {
        const chunks = pendingChunks.splice(0);
        queueMicrotask(() => {
          if (ended) return;
          for (const chunk of chunks) listener(chunk);
        });
      }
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
}

/** Node `net` implementation of the raw socket factory (Electron/CI path). */
export function createNodeAdapter(opts: NodeAdapterOptions = {}): RawSocketFactory {
  const host = opts.host ?? SAM_HOST_DEFAULT;
  const port = opts.port ?? SAM_PORT;
  const defaultTimeout = opts.connectTimeoutMs ?? 5000;

  const connect = (timeoutMs: number): Promise<net.Socket> =>
    new Promise((resolve, reject) => {
      const sock = net.connect({ host, port });
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`connect timeout after ${timeoutMs}ms (${host}:${port})`));
      }, timeoutMs);
      sock.once('connect', () => {
        clearTimeout(timer);
        sock.setNoDelay(true);
        resolve(sock);
      });
      sock.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

  return {
    async openSocket(socketOpts: OpenSocketOptions = {}): Promise<DuplexSocket> {
      const sock = await connect(socketOpts.timeoutMs ?? defaultTimeout);
      return wrapNetSocket(sock);
    },
    async probe(probeOpts: OpenSocketOptions = {}): Promise<boolean> {
      try {
        const sock = await connect(probeOpts.timeoutMs ?? defaultTimeout);
        sock.destroy();
        return true;
      } catch {
        return false;
      }
    }
  };
}

/** Convenience: dial a raw SAM stream over the node adapter. */
export async function nodeStreamConnect(
  adapter: RawSocketFactory,
  sessionId: string,
  destB64: string,
  timeoutMs = 30_000
): Promise<StreamConn> {
  const { connectOverSocket } = await import('../sam/stream.js');
  const sock = await adapter.openSocket({ timeoutMs });
  return connectOverSocket(sock, sessionId, destB64, timeoutMs);
}

export type { StreamConn, Unsubscribe };

/**
 * WebSocket adapter (T024 / FR-002, FR-009) — Web/PWA fallback via sam-proxy.
 *
 * The sam-proxy bridges raw SAM bytes over WebSocket (one WS connection per
 * SAM socket; frames carry the byte stream, text or binary — the SAM plane is
 * UTF-8 lines, stream data is NDJSON). Uses the browser/undici global
 * `WebSocket`, so it runs in the PWA and in Node >= 22 tests alike.
 */

import type {
  Bytes,
  DuplexSocket,
  OpenSocketOptions,
  RawSocketFactory,
  Unsubscribe
} from './contract.js';

export interface WsAdapterOptions {
  /** sam-proxy endpoint, e.g. `ws://127.0.0.1:7657`. */
  url: string;
  connectTimeoutMs?: number;
}

export function createWsAdapter(opts: WsAdapterOptions): RawSocketFactory {
  const defaultTimeout = opts.connectTimeoutMs ?? 5000;

  return {
    async openSocket(socketOpts: OpenSocketOptions = {}): Promise<DuplexSocket> {
      return openWsSocket(opts.url, socketOpts.timeoutMs ?? defaultTimeout);
    },
    async probe(probeOpts: OpenSocketOptions = {}): Promise<boolean> {
      let socket: DuplexSocket | null = null;
      try {
        socket = await openWsSocket(opts.url, probeOpts.timeoutMs ?? defaultTimeout);
        return true;
      } catch {
        return false;
      } finally {
        socket?.destroy();
      }
    }
  };
}

export function openWsSocket(url: string, timeoutMs: number): Promise<DuplexSocket> {
  const WS = globalThis.WebSocket;
  if (typeof WS !== 'function') {
    return Promise.reject(new Error('WebSocket is not available in this runtime'));
  }
  return new Promise<DuplexSocket>((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WS(url);
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    // Browser- und undici-WebSockets liefern Binärframes standardmäßig als
    // Blob — wir wollen ArrayBuffer (siehe message-Handler unten).
    try {
      (ws as unknown as { binaryType: string }).binaryType = 'arraybuffer';
    } catch {
      /* older runtimes: Blob-Fallback im Handler greift */
    }
    let settled = false;
    let ended = false;
    const dataListeners = new Set<(chunk: Bytes) => void>();
    const endListeners: Array<() => void> = [];
    const errorListeners = new Set<(err: Error) => void>();
    /** Frames arriving before a consumer subscribed (browser event semantics). */
    const pendingChunks: Bytes[] = [];

    const markEnded = (): void => {
      if (ended) return;
      ended = true;
      for (const l of [...endListeners]) l();
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      reject(new Error(`ws connect timeout after ${timeoutMs}ms (${url})`));
    }, timeoutMs);

    ws.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        write(data) {
          if (ended) throw new Error('ws socket already closed');
          if (typeof data === 'string') {
            ws.send(data);
          } else {
            ws.send(data as unknown as ArrayBufferView);
          }
        },
        end() {
          markEnded();
          try {
            ws.close();
          } catch {
            /* ignore */
          }
        },
        destroy() {
          markEnded();
          try {
            ws.close();
          } catch {
            /* ignore */
          }
        },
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
      });
    });

    const dispatchChunk = (chunk: Bytes): void => {
      if (dataListeners.size === 0) {
        pendingChunks.push(chunk);
        return;
      }
      for (const l of [...dataListeners]) l(chunk);
    };

    ws.addEventListener('message', (event: MessageEvent) => {
      if (ended) return;
      const raw = event.data;
      let chunk: Bytes;
      if (typeof raw === 'string') {
        chunk = new TextEncoder().encode(raw);
      } else if (raw instanceof ArrayBuffer) {
        chunk = new Uint8Array(raw);
      } else if (ArrayBuffer.isView(raw)) {
        chunk = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      } else if (typeof Blob !== 'undefined' && raw instanceof Blob) {
        // Fallback für Runtimes ohne beschreibbares binaryType (z. B. alte WebView).
        raw
          .arrayBuffer()
          .then((ab) => {
            if (ended) return;
            dispatchChunk(new Uint8Array(ab));
          })
          .catch(() => undefined);
        return;
      } else {
        return;
      }
      dispatchChunk(chunk);
    });

    ws.addEventListener('close', () => {
      clearTimeout(timer);
      markEnded();
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      markEnded();
      const err = new Error('ws error');
      for (const l of [...errorListeners]) l(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

export type { Unsubscribe };

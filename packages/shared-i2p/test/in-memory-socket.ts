/**
 * In-memory duplex socket pair (T001) — deterministic plumbing for the wire
 * suite, the mock router and lifecycle tests. Delivery is queued via
 * microtasks; writes AFTER close throw (so senders notice dead streams).
 */

import type { Bytes, DuplexSocket } from '../src/adapters/contract.js';

export class MemSocket implements DuplexSocket {
  private readonly dataListeners = new Set<(chunk: Bytes) => void>();
  private readonly endListeners: Array<() => void> = [];
  private readonly errorListeners = new Set<(err: Error) => void>();
  /** Chunks arriving before any consumer subscribed (TCP-kernel semantics). */
  private readonly pendingChunks: Bytes[] = [];
  private peer: MemSocket | null = null;
  private ended = false;

  constructor(readonly label: string) {}

  static createPair(labelA = 'a', labelB = 'b'): [MemSocket, MemSocket] {
    const a = new MemSocket(labelA);
    const b = new MemSocket(labelB);
    a.peer = b;
    b.peer = a;
    return [a, b];
  }

  get isEnded(): boolean {
    return this.ended;
  }

  write(data: Bytes | string): void {
    if (this.ended || !this.peer || this.peer.ended) {
      throw new Error(`write on closed socket (${this.label})`);
    }
    const chunk: Bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data.slice();
    const peer = this.peer;
    // Deliver asynchronously so write→reply cycles need an awaited tick.
    queueMicrotask(() => {
      if (!peer.ended) peer.receive(chunk);
    });
  }

  end(): void {
    this.close();
  }

  destroy(): void {
    this.close();
  }

  onData(listener: (chunk: Bytes) => void): () => void {
    this.dataListeners.add(listener);
    // Replay chunks that arrived before the first consumer attached — mirrors
    // kernel socket buffering between handshake and consumer attach.
    if (this.pendingChunks.length > 0) {
      const chunks = this.pendingChunks.splice(0);
      queueMicrotask(() => {
        if (this.ended) return;
        for (const chunk of chunks) listener(chunk);
      });
    }
    return () => this.dataListeners.delete(listener);
  }

  onEnd(listener: () => void): () => void {
    if (this.ended) {
      queueMicrotask(listener);
      return () => undefined;
    }
    this.endListeners.push(listener);
    return () => {
      const idx = this.endListeners.indexOf(listener);
      if (idx >= 0) this.endListeners.splice(idx, 1);
    };
  }

  onError(listener: (err: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  /** Test hook: simulate the remote side pushing bytes into this socket. */
  receive(chunk: Bytes): void {
    if (this.ended) return;
    const copy = chunk.slice();
    if (this.dataListeners.size === 0) {
      this.pendingChunks.push(copy);
      return;
    }
    for (const l of [...this.dataListeners]) l(copy);
  }

  /** Test hook: close only this side (peer sees end, cannot write anymore). */
  close(): void {
    if (this.ended) return;
    this.ended = true;
    const peer = this.peer;
    for (const l of [...this.endListeners]) l();
    this.endListeners.length = 0;
    this.dataListeners.clear();
    this.errorListeners.clear();
    if (peer && !peer.ended) peer.close();
  }
}

/** Awaits one macrotask so queued microtask deliveries have flushed. */
export async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

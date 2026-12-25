/**
 * Idempotente Outbox (T016 / FR-005): replays jede Nachricht exakt einmal pro
 * `msg.id` — auch bei gleichzeitigen Drains (In-Flight-Guard) und über
 * Restarts hinweg via Persistenz-Interface (SQLite/Capacitor Preferences
 * werden von den Apps in Spec 004 vereinheitlicht; hier nur der Contract).
 */

export interface OutboxItem {
  /** Envelope id (UUID) — the idempotency key. */
  msgId: string;
  /** Peer b32 address. */
  peerB32: string;
  /** Payload (OpenPGP-armored ciphertext, ASCII). */
  body: string;
  attempts: number;
  lastError?: string;
  queuedAt: number;
  /** Epoch ms of last delivery attempt. */
  lastAttemptAt?: number;
}

export interface OutboxStore {
  load(): Promise<OutboxItem[]>;
  /** Full snapshot replace; implementations must be crash-safe enough for chat. */
  save(items: OutboxItem[]): Promise<void>;
}

export class MemoryOutboxStore implements OutboxStore {
  private items: OutboxItem[] = [];
  async load(): Promise<OutboxItem[]> {
    return this.items.map((i) => ({ ...i }));
  }
  async save(items: OutboxItem[]): Promise<void> {
    this.items = items.map((i) => ({ ...i }));
  }
}

export interface OutboxEnqueueInput {
  msgId: string;
  peerB32: string;
  body: string;
  now?: number;
}

export interface DrainResult {
  delivered: string[];
  failed: Array<{ msgId: string; error: string }>;
  /** Items skipped because another drain already had them in flight. */
  skippedInFlight: string[];
}

export interface OutboxOptions {
  store?: OutboxStore;
  now?: () => number;
}

export class Outbox {
  private items = new Map<string, OutboxItem>();
  private readonly inFlight = new Set<string>();
  private readonly store: OutboxStore;
  private readonly now: () => number;

  constructor(opts: OutboxOptions = {}) {
    this.store = opts.store ?? new MemoryOutboxStore();
    this.now = opts.now ?? Date.now;
  }

  /** Loads persisted items (queued/failed replay candidates). */
  async load(): Promise<void> {
    const items = await this.store.load();
    this.items = new Map();
    for (const item of items) this.items.set(item.msgId, item);
  }

  async enqueue(input: OutboxEnqueueInput): Promise<void> {
    const existing = this.items.get(input.msgId);
    if (existing) return; // idempotent enqueue by msg.id
    this.items.set(input.msgId, {
      msgId: input.msgId,
      peerB32: input.peerB32,
      body: input.body,
      attempts: 0,
      queuedAt: input.now ?? this.now()
    });
    await this.persist();
  }

  /**
   * Delivers every pending item exactly once per msg.id, sequentially in
   * enqueue order. Concurrent drains skip items already in flight (no
   * double-delivery). Delivery failure keeps the item for the next drain.
   */
  async drain(deliver: (item: OutboxItem) => Promise<void>): Promise<DrainResult> {
    const result: DrainResult = { delivered: [], failed: [], skippedInFlight: [] };
    for (const item of [...this.items.values()]) {
      if (this.inFlight.has(item.msgId)) {
        result.skippedInFlight.push(item.msgId);
        continue;
      }
      this.inFlight.add(item.msgId);
      try {
        await deliver(item);
        await this.markDelivered(item.msgId);
        result.delivered.push(item.msgId);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await this.markFailed(item.msgId, message);
        result.failed.push({ msgId: item.msgId, error: message });
      } finally {
        this.inFlight.delete(item.msgId);
      }
    }
    return result;
  }

  async markDelivered(msgId: string): Promise<void> {
    if (this.items.delete(msgId)) await this.persist();
  }

  async markFailed(msgId: string, error: string): Promise<void> {
    const item = this.items.get(msgId);
    if (!item) return;
    item.attempts += 1;
    item.lastError = error;
    item.lastAttemptAt = this.now();
    await this.persist();
  }

  /** Replay candidates, in enqueue order. */
  pending(): OutboxItem[] {
    return [...this.items.values()].map((i) => ({ ...i }));
  }

  get size(): number {
    return this.items.size;
  }

  /** Items currently being delivered by a drain (not replayable right now). */
  inFlightIds(): string[] {
    return [...this.inFlight];
  }

  private async persist(): Promise<void> {
    await this.store.save(this.pending());
  }
}

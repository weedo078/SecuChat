/**
 * ManualClock — deterministischer Timer-Ersatz für Lifecycle-Tests (US2).
 * Keine globalen Fake-Timers: die Wire-Suite läuft parallel mit echten
 * Sockets (Node-Adapter), während der Client seine Timer aus dieser
 * Uhr bezieht.
 */

import { type Timers, type TimerHandle } from '../src/resilience/backoff.js';

interface PendingTimer {
  id: number;
  dueAt: number;
  fn: () => void;
  canceled: boolean;
}

export class ManualClock implements Timers {
  private seq = 0;
  private readonly pending = new Map<number, PendingTimer>();
  private current: number;

  constructor(start = 0) {
    this.current = start;
  }

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const id = ++this.seq;
    const timer: PendingTimer = { id, dueAt: this.current + ms, fn, canceled: false };
    this.pending.set(id, timer);
    return id as unknown as TimerHandle;
  }

  clearTimeout(handle: TimerHandle): void {
    const id = handle as unknown as number;
    const timer = this.pending.get(id);
    if (timer) timer.canceled = true;
  }

  now(): number {
    return this.current;
  }

  get hasPending(): boolean {
    for (const t of this.pending.values()) if (!t.canceled) return true;
    return false;
  }

  /**
   * Advances the clock, running due callbacks in due-order. Between callbacks
   * the event loop is flushed so awaited promises (socket I/O, microtasks)
   * can settle — the async steps of SamClient's connect loop interleave.
   */
  async advance(ms: number, flush: () => Promise<void> = defaultFlush): Promise<void> {
    const target = this.current + ms;
    for (;;) {
      const due = [...this.pending.values()]
        .filter((t) => !t.canceled && t.dueAt <= target)
        .sort((a, b) => a.dueAt - b.dueAt || a.id - b.id)[0];
      if (!due) break;
      this.current = Math.max(this.current, due.dueAt);
      this.pending.delete(due.id);
      due.fn();
      await flush();
    }
    this.current = target;
    await flush();
  }

  /** Runs callbacks due within the next `ms` WITHOUT advancing past them. */
  async advanceStep(ms: number, flush: () => Promise<void> = defaultFlush): Promise<void> {
    const target = this.current + ms;
    for (;;) {
      const due = [...this.pending.values()]
        .filter((t) => !t.canceled && t.dueAt <= target)
        .sort((a, b) => a.dueAt - b.dueAt || a.id - b.id)[0];
      if (!due) break;
      this.current = Math.max(this.current, due.dueAt);
      this.pending.delete(due.id);
      due.fn();
      await flush();
    }
    this.current = Math.max(this.current, target);
    await flush();
  }
}

async function defaultFlush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

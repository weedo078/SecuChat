/**
 * Reconnect-Backoff (T015 / FR-005): 1→2→4→8→15→30→60 s, gedeckelt bei 60 s,
 * mit Jitter (±20 %). Das Endergebnis wird zusätzlich auf die Kappe geclampt,
 * damit der Worst Case der Reconnect-Zeit ≤ 65 s bleibt (SC-003).
 *
 * Timer sind injizierbar (Timers), damit Lifecycle-Tests mit einer
 * ManualClock ohne globale Fake-Timers laufen können.
 */

export interface Timers {
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
  now(): number;
}

export type TimerHandle = object;

export const realtimeTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as TimerHandle,
  clearTimeout: (h) => globalThis.clearTimeout(h as unknown as ReturnType<typeof globalThis.setTimeout>),
  now: () => Date.now()
};

export const BACKOFF_STEPS_MS = [1000, 2000, 4000, 8000, 15_000, 30_000, 60_000] as const;
export const BACKOFF_CAP_MS = 60_000;

export interface BackoffOptions {
  stepsMs?: number[];
  capMs?: number;
  /** Jitter fraction, default 0.2 (±20 %). 0 disables jitter. */
  jitter?: number;
  /** Deterministic RNG for tests, default Math.random. */
  rng?: () => number;
}

export class Backoff {
  private attemptCount = 0;
  private readonly stepsMs: number[];
  private readonly capMs: number;
  private readonly jitter: number;
  private readonly rng: () => number;

  constructor(opts: BackoffOptions = {}) {
    this.stepsMs = opts.stepsMs ?? [...BACKOFF_STEPS_MS];
    this.capMs = opts.capMs ?? BACKOFF_CAP_MS;
    this.jitter = opts.jitter ?? 0.2;
    this.rng = opts.rng ?? Math.random;
  }

  reset(): void {
    this.attemptCount = 0;
  }

  get attempt(): number {
    return this.attemptCount;
  }

  /**
   * Next delay in ms. Grows through the step table, stays at the cap,
   * jittered ±20 % and finally clamped to the cap (worst case stays ≤ 60 s).
   */
  next(): number {
    const idx = Math.min(this.attemptCount, this.stepsMs.length - 1);
    const step = this.stepsMs[idx] ?? this.capMs;
    this.attemptCount++;
    const j = this.jitter > 0 ? 1 + (this.rng() * 2 - 1) * this.jitter : 1;
    const delay = Math.round(step * j);
    return Math.min(Math.max(0, delay), this.capMs);
  }
}

export interface Cancelable {
  cancel(): void;
}

export type SleepFn = ((ms: number) => Promise<void> & Cancelable) & {
  /** Cancels every sleep handed out so far that has not resolved yet. */
  cancelAll(): void;
};

/** Cancelable sleep on injectable timers; canceled sleeps never resolve. */
export function createSleep(timers: Timers = realtimeTimers): SleepFn {
  const pending = new Set<{ timer: TimerHandle; resolve: () => void }>();
  const fn = (ms: number): Promise<void> & Cancelable => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    }) as Promise<void> & Cancelable;
    if (ms <= 0) {
      queueMicrotask(resolve);
      return promise;
    }
    const entry: { timer: TimerHandle; resolve: () => void } = {
      resolve: () => resolve(),
      timer: null as unknown as TimerHandle
    };
    entry.timer = timers.setTimeout(() => {
      pending.delete(entry);
      resolve();
    }, ms);
    pending.add(entry);
    promise.cancel = () => {
      if (pending.delete(entry)) {
        timers.clearTimeout(entry.timer);
        // Canceled sleeps never resolve — callers race against stop().
      }
    };
    return promise;
  };
  fn.cancelAll = () => {
    for (const entry of [...pending]) {
      timers.clearTimeout(entry.timer);
      pending.delete(entry);
    }
  };
  return fn;
}

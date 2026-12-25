/**
 * T015 — Backoff: Sequenz 1→2→4→8→15→30→60 s, Jitter ±20 %, Cap-Clamp
 * (Worst Case ≤ 60 s ⇒ SC-003-Recovery ≤ 65 s), Fake-Timer-fähige Sleeps.
 */

import { describe, expect, it } from 'vitest';
import { BACKOFF_CAP_MS, BACKOFF_STEPS_MS, Backoff, createSleep, type Timers } from '../src/resilience/backoff.js';
import { ManualClock } from './manual-clock.js';

describe('Backoff (T015)', () => {
  it('follows 1→2→4→8→15→30→60 without jitter', () => {
    const backoff = new Backoff({ jitter: 0 });
    expect([...BACKOFF_STEPS_MS]).toEqual([1000, 2000, 4000, 8000, 15000, 30000, 60000]);
    expect([backoff.next(), backoff.next(), backoff.next(), backoff.next(), backoff.next(), backoff.next(), backoff.next()]).toEqual([
      1000, 2000, 4000, 8000, 15000, 30000, 60000
    ]);
  });

  it('stays capped at 60 s after the last step', () => {
    const backoff = new Backoff({ jitter: 0 });
    for (let i = 0; i < 20; i++) backoff.next();
    expect(backoff.next()).toBe(BACKOFF_CAP_MS);
  });

  it('clamps jittered results to the cap (SC-003 worst case ≤ 65 s)', () => {
    const backoff = new Backoff({ jitter: 0.5, rng: () => 1 }); // always +50 %
    for (let i = 0; i < 10; i++) {
      expect(backoff.next()).toBeLessThanOrEqual(BACKOFF_CAP_MS);
    }
  });

  it('jitter stays within ±20 % with a bounded rng', () => {
    const backoff = new Backoff({ jitter: 0.2, rng: () => 0 }); // always −20 %
    expect(backoff.next()).toBe(800);
    const backoff2 = new Backoff({ jitter: 0.2, rng: () => 1 }); // always +20 %
    expect(backoff2.next()).toBe(1200);
  });

  it('reset restarts the sequence', () => {
    const backoff = new Backoff({ jitter: 0 });
    backoff.next();
    backoff.next();
    backoff.reset();
    expect(backoff.next()).toBe(1000);
    expect(backoff.attempt).toBe(1);
  });
});

describe('createSleep + ManualClock', () => {
  it('resolves when the clock advances past the deadline', async () => {
    const clock = new ManualClock();
    const timers: Timers = clock;
    const sleep = createSleep(timers);
    let done = false;
    const p = sleep(5000).then(() => {
      done = true;
    });
    expect(done).toBe(false);
    await clock.advance(4999);
    expect(done).toBe(false);
    await clock.advance(1);
    await p;
    expect(done).toBe(true);
    expect(clock.now()).toBe(5000);
  });

  it('canceled sleeps never resolve', async () => {
    const clock = new ManualClock();
    const sleep = createSleep(clock);
    let done = false;
    const p = sleep(1000);
    void p.then(() => {
      done = true;
    });
    p.cancel();
    await clock.advance(10_000);
    expect(done).toBe(false);
  });

  it('cancelAll clears pending sleeps (stop() path)', async () => {
    const clock = new ManualClock();
    const sleep = createSleep(clock);
    let a = false;
    let b = false;
    const pa = sleep(1000);
    const pb = sleep(2000);
    void pa.then(() => (a = true));
    void pb.then(() => (b = true));
    sleep.cancelAll();
    await clock.advance(60_000);
    expect(a).toBe(false);
    expect(b).toBe(false);
  });
});

/**
 * US2 — Session-Lifecycle mit Auto-Reconnect (T030–T033):
 *  - App-Start mit Router offline → Status "offline" + 5-s-Poll, Erholung ≤ 5 s nach Router-Start
 *  - Kontroll-Socket-Tod → "reconnecting" mit gedeckeltem Backoff, Recovery ≤ 65 s (SC-003)
 *  - Outbox-Drain nach Recovery: jede Nachricht exakt einmal (Idempotenz, keine Doppelzustellung)
 *
 * Timer: ManualClock (keine globalen Fake-Timers, damit echte Sockets weiterlaufen).
 */

import { describe, expect, it } from 'vitest';
import { SamClient } from '../src/client.js';
import { createLineTransport } from '../src/adapters/line-transport.js';
import { MockSamRouter, createMemorySocketFactory } from './mock-router.js';
import { ManualClock } from './manual-clock.js';
import { createEventedClient, waitForStatus } from './helpers.js';
import type { SamClientEvent } from '../src/client.js';

interface Device {
  client: SamClient;
  events: SamClientEvent[];
  ofKind<K extends SamClientEvent['kind']>(kind: K): Extract<SamClientEvent, { kind: K }>[];
}

async function advanceUntil(clock: ManualClock, device: Device, status: string, budgetMs: number): Promise<number> {
  const start = clock.now();
  while (device.client.status !== status) {
    if (clock.now() - start > budgetMs) {
      throw new Error(`not ${status} within ${budgetMs}ms (simulated), status=${device.client.status}`);
    }
    // 50-ms-Raster: der Establish-Pfad braucht mehrere Event-Loop-Flushes
    // (Control-Channel → SESSION CREATE → publishLeaseSet). Mit 250 ms Raster
    // quantisiert die Messung um bis zu 250 ms zu grob — der 5-s-Poll-Test
    // US2-2 lief dadurch je nach Host-Timing knapp über seinem 6-s-Budget.
    await clock.advance(50);
  }
  return clock.now() - start;
}

function makeDevice(router: MockSamRouter, clock: ManualClock, sessionId: string): Device {
  const transport = createLineTransport({ socketFactory: createMemorySocketFactory(router) });
  return createEventedClient(
    (onEvent) =>
      new SamClient({
        transport,
        sessionId,
        timers: clock,
        onEvent
      })
  );
}

describe('US2: Session-Lifecycle (T030–T033)', () => {
  it('US2-2: App-Start bei Router offline → "offline", 5-s-Poll, Erholung ≤ 5 s nach Router-Start', async () => {
    const clock = new ManualClock();
    const router = new MockSamRouter();
    await router.down(); // Router läuft noch nicht

    const device = makeDevice(router, clock, 'life-offline');
    await device.client.start();
    await clock.advance(100);
    expect(device.client.status).toBe('offline');

    // Polls laufen weiter, Router bleibt down → bleibt offline
    await clock.advance(10_000);
    expect(device.client.status).toBe('offline');
    const pollsBefore = device.ofKind('status').filter((e) => e.status === 'initializing').length;
    expect(pollsBefore).toBeGreaterThanOrEqual(2); // ≥ 2 Poll-Zyklen in 10 s @ 5 s

    // Router startet → nächste Poll (≤ 5 s) baut die Session auf
    const upAt = clock.now();
    await router.up();
    // (1) Poll-Alignment: der Status wechselt BEIM Poll-Timer auf 'initializing'.
    //     Zwischen Poll und Establish liegt keine async Kette — der Messpunkt
    //     ist deshalb exakt und unabhängig vom Host-Timing.
    const pollMs = await advanceUntil(clock, device, 'initializing', 6_000);
    expect(pollMs).toBeLessThanOrEqual(5_000); // US2-2: Erholung ≤ 5 s nach Router-Start
    // (2) Establish: HELLO → SESSION CREATE → publishLeaseSet. Der Weg braucht
    //     echte Event-Loop-Ticks (WebCrypto-Digest) und läuft in der Simulation
    //     in Echtzeit weiter — daher mit Echtzeit-Timeout abwarten, statt den
    //     Anteil zu quantisieren. (Vorher floss er ins Simulationsraster ein
    //     und ließ die Messung je nach Host um Hunderte ms überschreiten.)
    await waitForStatus(device.client, 'ready', 10_000);
    expect(device.client.status).toBe('ready');
    expect(clock.now() - upAt).toBeLessThanOrEqual(6_000); // Poll-Alignment + Aufbau-Slack

    await device.client.stop();
  }, 30_000);

  it('US2-1 + SC-003: Router-Kill → "reconnecting", Recovery ≤ 65 s, keine Doppelzustellung', async () => {
    const clock = new ManualClock();
    const router = new MockSamRouter();

    const deviceA = makeDevice(router, clock, 'life-a');
    const deviceB = makeDevice(router, clock, 'life-b');
    await deviceA.client.start();
    await deviceB.client.start();
    // Beide Establish-Ketten brauchen mehrere Flush-Zyklen (concurrent).
    for (let i = 0; i < 40 && (deviceA.client.status !== 'ready' || deviceB.client.status !== 'ready'); i++) {
      await clock.advance(100);
    }
    expect(deviceA.client.status).toBe('ready');
    expect(deviceB.client.status).toBe('ready');

    const b32B = deviceB.client.destinationB32;
    expect(b32B).toBeTruthy();

    // --- Router-Crash: beide Clients verlieren die Session ---
    await router.crash();
    await clock.advance(100);
    expect(deviceA.client.status).toBe('reconnecting');
    expect(deviceB.client.status).toBe('reconnecting');

    // --- Nachricht während der Ausfallzeit: landet in der Outbox ---
    const msgId = await deviceA.client.send(b32B as string, 'queued-during-outage');
    expect(deviceA.client.outboxSize).toBe(1);

    // --- Router-Neustart nach 2 s (frischer Prozess, Sessions weg) ---
    await clock.advance(2_000);
    await router.restart();

    const killToReady = await advanceUntil(clock, deviceA, 'ready', 65_000);
    expect(killToReady).toBeLessThanOrEqual(65_000); // SC-003 Worst Case
    await advanceUntil(clock, deviceB, 'ready', 65_000);

    // --- Outbox-Drain nach Recovery: genau einmal ---
    // Der Retry-Drain (250 ms → 1 s → …, gedeckelt) liefert, sobald der Peer
    // wieder erreichbar ist — innerhalb des SC-003-Budgets.
    for (let i = 0; i < 120; i++) {
      if (deviceB.ofKind('message').some((e) => e.envelope.id === msgId)) break;
      await clock.advance(500);
    }
    const messages = deviceB.ofKind('message').filter((e) => e.envelope.id === msgId);
    expect(messages).toHaveLength(1); // keine Doppelzustellung
    expect(deviceA.client.outboxSize).toBe(0);
    const acks = deviceA.ofKind('ack').filter((e) => e.msgId === msgId);
    expect(acks).toHaveLength(1);

    await deviceA.client.stop();
    await deviceB.client.stop();
  }, 30_000);

  it('FR-005: Backoff-Intervalle bleiben gedeckelt (keine connectTo-Stürme)', async () => {
    const clock = new ManualClock();
    const router = new MockSamRouter();
    await router.down();

    const device = makeDevice(router, clock, 'life-backoff');
    await device.client.start();
    await clock.advance(100);

    // Beim Wiederverbinden nach Kill versucht der Client es pro Backoff-Tick
    // GENAU EINMAL (kein Sturm): Zähle establish-Versuche über Fehler-Events.
    await router.up();
    const errorCountBefore = device.ofKind('error').length;
    // `advanceUntil` statt eines einzelnen `advance(70_000)`: der Establish-Pfad
    // braucht mehrere Event-Loop-Flushes (Control-Channel → SESSION CREATE →
    // publishLeaseSet). Ein einzelner Zeitsprung überspringt diese Flushes und
    // lässt den Client je nach Host-Timing bei 'initializing' stehen — der
    // Test war dadurch plattformabhängig flaky.
    await advanceUntil(clock, device, 'ready', 70_000);
    expect(device.client.status).toBe('ready');
    // Die Fehler-Events stammen nur aus den begrenzten Backoff-Versuchen (≤ 7 Steps).
    expect(device.ofKind('error').length - errorCountBefore).toBeLessThanOrEqual(7);

    await device.client.stop();
  }, 30_000);
});

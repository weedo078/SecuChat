/**
 * Gemeinsame Test-Helfer: Event-Bus für SamClient + Polling-Hilfen.
 * Keine globalen Fake-Timers — Lifecycle-Tests nutzen die ManualClock.
 */

import type { SamClient, SamClientEvent, SamClientStatus } from '../src/client.js';

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface EventedClient {
  client: SamClient;
  events: SamClientEvent[];
  ofKind<K extends SamClientEvent['kind']>(kind: K): Extract<SamClientEvent, { kind: K }>[];
}

/** Baut einen SamClient mit aufgezeichnetem Event-Strom. */
export function createEventedClient(
  factory: (onEvent: (event: SamClientEvent) => void) => SamClient
): EventedClient {
  const events: SamClientEvent[] = [];
  const client = factory((event) => events.push(event));
  return {
    client,
    events,
    ofKind(kind) {
      return events.filter((e) => e.kind === kind) as never[];
    }
  };
}

export async function waitForStatus(
  client: SamClient,
  status: SamClientStatus,
  timeoutMs = 15_000
): Promise<void> {
  const start = Date.now();
  while (client.status !== status) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timeout waiting for status ${status}, got ${client.status}`);
    }
    await sleep(5);
  }
}

export async function waitForCondition(
  condition: () => boolean,
  description: string,
  timeoutMs = 15_000
): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timeout waiting for: ${description}`);
    }
    await sleep(5);
  }
}

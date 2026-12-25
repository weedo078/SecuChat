/**
 * T016 — Outbox: idempotentes Replay per msg.id, In-Flight-Guard bei
 * gleichzeitigen Drains, Persistenz-Roundtrip (FR-005 / US2-3).
 */

import { describe, expect, it } from 'vitest';
import { MemoryOutboxStore, Outbox, type OutboxItem, type OutboxStore } from '../src/resilience/outbox.js';

describe('Outbox (T016)', () => {
  const item = (msgId: string, peerB32 = 'peer.b32.i2p'): { msgId: string; peerB32: string; body: string } => ({
    msgId,
    peerB32,
    body: '-----BEGIN PGP MESSAGE-----armored-----END PGP MESSAGE-----'
  });

  it('enqueue is idempotent per msg.id', async () => {
    const outbox = new Outbox();
    await outbox.enqueue(item('id-1'));
    await outbox.enqueue(item('id-1'));
    expect(outbox.size).toBe(1);
  });

  it('drain delivers each item exactly once and empties the queue', async () => {
    const outbox = new Outbox();
    await outbox.enqueue(item('a'));
    await outbox.enqueue(item('b'));
    const delivered: string[] = [];
    const result = await outbox.drain(async (i) => {
      delivered.push(i.msgId);
    });
    expect(delivered.sort()).toEqual(['a', 'b']);
    expect(result.delivered.sort()).toEqual(['a', 'b']);
    expect(outbox.size).toBe(0);
  });

  it('failed items stay queued for the next drain, attempts counter grows', async () => {
    const outbox = new Outbox();
    await outbox.enqueue(item('a'));
    const first = await outbox.drain(async () => {
      throw new Error('dial failed');
    });
    expect(first.failed).toHaveLength(1);
    expect(outbox.size).toBe(1);
    expect(outbox.pending()[0]?.attempts).toBe(1);
    expect(outbox.pending()[0]?.lastError).toBe('dial failed');

    const second = await outbox.drain(async () => undefined);
    expect(second.delivered).toEqual(['a']);
    expect(outbox.size).toBe(0);
  });

  it('concurrent drains never double-deliver (In-Flight-Guard)', async () => {
    const outbox = new Outbox();
    await outbox.enqueue(item('a'));
    await outbox.enqueue(item('b'));
    const seen = new Map<string, number>();
    const deliver = async (i: OutboxItem): Promise<void> => {
      seen.set(i.msgId, (seen.get(i.msgId) ?? 0) + 1);
      await new Promise((resolve) => setTimeout(resolve, 5)); // langsame Zustellung
    };
    await Promise.all([outbox.drain(deliver), outbox.drain(deliver), outbox.drain(deliver)]);
    expect([...seen.values()].every((n) => n === 1)).toBe(true);
    expect(outbox.size).toBe(0);
  });

  it('persisted items survive load() (restart semantics)', async () => {
    const store: OutboxStore = new MemoryOutboxStore();
    const first = new Outbox({ store });
    await first.enqueue(item('persisted', 'friend.b32.i2p'));
    await first.enqueue(item('gone'));
    await first.markDelivered('gone');

    const second = new Outbox({ store });
    await second.load();
    expect(second.size).toBe(1);
    expect(second.pending()[0]?.msgId).toBe('persisted');
    expect(second.pending()[0]?.peerB32).toBe('friend.b32.i2p');

    const delivered: string[] = [];
    await second.drain(async (i) => {
      delivered.push(i.msgId);
    });
    expect(delivered).toEqual(['persisted']);
  });
});

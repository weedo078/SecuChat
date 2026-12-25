/**
 * T012 — Envelope-Validierung + NDJSON-Framing (FR-004).
 */

import { describe, expect, it } from 'vitest';
import {
  EnvelopeError,
  isEnvelope,
  isValidUuid,
  makeEnvelope,
  validateEnvelope
} from '../src/framing/envelope.js';
import { NdjsonFramer, decodeEnvelope, encodeEnvelope, encodeEnvelopeLine } from '../src/framing/ndjson.js';

describe('Envelope (T012)', () => {
  it('makeEnvelope fills v=1, id=UUID, ts, body', () => {
    const env = makeEnvelope('msg', '-----BEGIN PGP MESSAGE-----x-----END PGP MESSAGE-----');
    expect(env.v).toBe(1);
    expect(env.type).toBe('msg');
    expect(isValidUuid(env.id)).toBe(true);
    expect(env.ts).toBeGreaterThan(0);
    expect(env.body.startsWith('-----BEGIN PGP MESSAGE-----')).toBe(true);
  });

  it('rejects wrong version', () => {
    expect(() => validateEnvelope({ v: 2, type: 'msg', id: makeEnvelope('ack').id, ts: 1, body: 'x' })).toThrow(
      EnvelopeError
    );
  });

  it('rejects unknown type', () => {
    const env = makeEnvelope('ack');
    expect(() => validateEnvelope({ ...env, type: 'zap' })).toThrow(EnvelopeError);
  });

  it('rejects non-uuid ids and bad ts', () => {
    const env = makeEnvelope('ack');
    expect(() => validateEnvelope({ ...env, id: 'not-a-uuid' })).toThrow(EnvelopeError);
    expect(() => validateEnvelope({ ...env, ts: 'yesterday' })).toThrow(EnvelopeError);
    expect(() => validateEnvelope({ ...env, ts: Number.NaN })).toThrow(EnvelopeError);
  });

  it('msg requires a body, ack requires an empty body', () => {
    expect(() => makeEnvelope('msg', '')).toThrow(EnvelopeError);
    const ack = makeEnvelope('ack', '', '7e2b7a04-4f7f-4f8e-8d1f-5e2c9e5f0001');
    expect(ack.body).toBe('');
    expect(() => validateEnvelope({ ...ack, body: 'unexpected' })).toThrow(EnvelopeError);
  });

  it('isEnvelope type-guard', () => {
    expect(isEnvelope(makeEnvelope('ping', '', '7e2b7a04-4f7f-4f8e-8d1f-5e2c9e5f0002'))).toBe(true);
    expect(isEnvelope({ nope: true })).toBe(false);
  });
});

describe('NDJSON (T012)', () => {
  it('encode → decode roundtrip', () => {
    const env = makeEnvelope('msg', 'armored-block');
    expect(decodeEnvelope(encodeEnvelopeLine(env))).toEqual(env);
  });

  it('framer keeps frames across split/coalesced chunks', () => {
    const framer = new NdjsonFramer();
    const e1 = makeEnvelope('msg', 'one');
    const e2 = makeEnvelope('msg', 'two');
    const bytes1 = encodeEnvelope(e1);
    // Erster Chunk: nur die ersten 3 Bytes von Frame 1 (Split).
    expect(framer.push(bytes1.subarray(0, 3))).toEqual([]);
    // Zweiter Chunk: Rest von Frame 1 + kompletter Frame 2 in einem Segment (Merge).
    const tailPlusE2 = new Uint8Array([...bytes1.subarray(3), ...encodeEnvelope(e2)]);
    expect(framer.push(tailPlusE2)).toEqual([e1, e2]);
  });

  it('flush decodes a valid trailing frame without newline', () => {
    const framer = new NdjsonFramer();
    const env = makeEnvelope('pong', '', '7e2b7a04-4f7f-4f8e-8d1f-5e2c9e5f0003');
    framer.push(encodeEnvelope(env).subarray(0, -1));
    expect(framer.flush()).toEqual([env]);
  });

  it('decodeEnvelope throws on invalid JSON', () => {
    expect(() => decodeEnvelope('{nope')).toThrow(EnvelopeError);
  });
});

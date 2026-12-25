/**
 * SAM v3.1 HELLO VERSION handshake (T011).
 *
 * i2pd implements SAM 3.0/3.1 fully; 3.2/3.3 only partially — the client
 * therefore caps at 3.1 and never sends OPTION parameters (Spec 001 Edge Cases).
 */

import type { HelloRequestOptions } from '../adapters/contract.js';
import { SamProtocolError, type HelloReply, type SamReply } from './types.js';

export const SAM_MIN_VERSION = '3.0';
export const SAM_MAX_VERSION = '3.1';

export function buildHelloLine(opts: HelloRequestOptions = {}): string {
  const min = opts.min ?? SAM_MIN_VERSION;
  const max = opts.max ?? SAM_MAX_VERSION;
  return `HELLO VERSION MIN=${min} MAX=${max}`;
}

export function parseHelloReply(reply: SamReply): HelloReply {
  if (reply.kind !== 'HELLO REPLY') {
    throw new SamProtocolError(`expected HELLO REPLY, got: ${reply.kind}`);
  }
  const result = reply.kv['RESULT'];
  if (result !== 'OK') {
    // Router refuses the range entirely — surfaces as SamError upstream.
    const err = new Error(`HELLO failed: ${result ?? 'no RESULT'}`);
    err.name = 'SamError';
    throw err;
  }
  const version = reply.kv['VERSION'];
  if (!version) {
    throw new SamProtocolError('HELLO REPLY without VERSION');
  }
  return { version, kv: reply.kv };
}

/**
 * NDJSON framing (FR-004): one JSON envelope per `\n`-terminated line, UTF-8.
 * Reuses the line parser, so frames survive arbitrary TCP segment splits/merges.
 */

import type { Bytes } from '../adapters/contract.js';
import { LineParser, LineTooLongError, encodeLine } from '../sam/parser.js';
import { EnvelopeError, validateEnvelope, type Envelope } from './envelope.js';

export function encodeEnvelope(envelope: Envelope): Bytes {
  return encodeLine(JSON.stringify(envelope));
}

export function encodeEnvelopeLine(envelope: Envelope): string {
  return JSON.stringify(envelope);
}

/** Decodes ONE NDJSON line into a validated envelope. */
export function decodeEnvelope(line: string): Envelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new EnvelopeError(`invalid NDJSON: ${truncate(line)}`);
  }
  return validateEnvelope(parsed);
}

/** Streaming framer: feed raw chunks, receive validated envelopes in order. */
export class NdjsonFramer {
  private readonly parser: LineParser;
  constructor(opts?: { maxLineBytes?: number }) {
    this.parser = new LineParser(opts);
  }

  push(chunk: Bytes): Envelope[] {
    const out: Envelope[] = [];
    for (const line of this.parser.push(chunk)) {
      if (line.length === 0) continue; // tolerate stray blank lines
      out.push(decodeEnvelope(line));
    }
    return out;
  }

  /** Envelope still pending at EOF (no trailing `\n`), if fully valid. */
  flush(): Envelope[] {
    const tail = this.parser.flush();
    if (!tail) return [];
    return [decodeEnvelope(tail)];
  }

  reset(): void {
    this.parser.reset();
  }
}

export { LineTooLongError };

function truncate(s: string, n = 64): string {
  return s.length <= n ? s : s.slice(0, n) + '…';
}

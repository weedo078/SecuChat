/**
 * Message envelope (FR-004 / data-model.md):
 * `{ "v": 1, "type": "hello"|"msg"|"ack"|"ping"|"pong", "id": "<uuid>", "ts": <epoch-ms>, "body": "<string>" }`
 */

export const ENVELOPE_TYPES = ['hello', 'msg', 'ack', 'ping', 'pong'] as const;
export type EnvelopeType = (typeof ENVELOPE_TYPES)[number];

export interface Envelope {
  v: 1;
  type: EnvelopeType;
  /** UUID. For `ack`: the msg.id being acknowledged. */
  id: string;
  /** Epoch milliseconds. */
  ts: number;
  /** `msg`: OpenPGP-armored ciphertext (ASCII). `ack`: "". */
  body: string;
}

export class EnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvelopeError';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLAIN_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(id: string): boolean {
  return PLAIN_UUID_RE.test(id);
}

function newId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  throw new EnvelopeError('crypto.randomUUID unavailable in this runtime');
}

export function makeEnvelope(
  type: EnvelopeType,
  body = '',
  id: string = newId(),
  ts: number = Date.now()
): Envelope {
  // Validate at construction so invalid envelopes never reach the wire.
  return validateEnvelope({ v: 1, type, id, ts, body });
}

/** Structural + semantic validation. Throws {@link EnvelopeError}. */
export function validateEnvelope(input: unknown): Envelope {
  if (typeof input !== 'object' || input === null) {
    throw new EnvelopeError('envelope is not an object');
  }
  const o = input as Record<string, unknown>;
  if (o['v'] !== 1) throw new EnvelopeError(`unsupported envelope version: ${String(o['v'])}`);
  const type = o['type'];
  if (typeof type !== 'string' || !(ENVELOPE_TYPES as readonly string[]).includes(type)) {
    throw new EnvelopeError(`unknown envelope type: ${String(type)}`);
  }
  const id = o['id'];
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new EnvelopeError(`invalid envelope id: ${String(id)}`);
  }
  const ts = o['ts'];
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts < 0) {
    throw new EnvelopeError(`invalid envelope ts: ${String(ts)}`);
  }
  const body = o['body'];
  if (typeof body !== 'string') throw new EnvelopeError('envelope body must be a string');
  if (type === 'msg' && body.length === 0) throw new EnvelopeError('msg envelope requires a body');
  if (type === 'ack' && body.length > 0) throw new EnvelopeError('ack envelope must carry an empty body');
  return { v: 1, type: type as EnvelopeType, id, ts, body };
}

export function isEnvelope(input: unknown): input is Envelope {
  try {
    validateEnvelope(input);
    return true;
  } catch {
    return false;
  }
}

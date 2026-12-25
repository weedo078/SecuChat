/**
 * SAM v3.1 reply types + error taxonomy (T002).
 *
 * Reply kinds: HELLO REPLY, SESSION STATUS, DEST REPLY, NAMING REPLY, STREAM STATUS.
 * See specs/001-unified-i2p-connectivity/data-model.md for the SAM sequence.
 */

/** Parsed key=value payload of a SAM reply line. */
export type SamKv = Record<string, string>;

export interface SamReply {
  /** Leading words of the line, e.g. `HELLO REPLY`, `STREAM STATUS`. */
  kind: string;
  kv: SamKv;
  /** The raw, unchanged line. */
  raw: string;
}

export interface HelloReply {
  /** Negotiated protocol version, `3.0` | `3.1` (client caps at 3.1, never 3.2/3.3). */
  version: string;
  kv: SamKv;
}

export interface DestReply {
  pubB64: string;
  privB64: string;
  kv: SamKv;
}

export interface SessionStatus {
  id: string;
  /** Public destination of this session, base64. */
  destB64: string;
  kv: SamKv;
}

export interface NamingReply {
  name: string;
  destB64: string;
  kv: SamKv;
}

export type SamResultCode =
  | 'OK'
  | 'CANT_REACH_PEER'
  | 'PEER_NOT_FOUND'
  | 'KEY_NOT_FOUND'
  | 'NO_LEASESET'
  | 'INVALID_KEY'
  | 'INVALID_ID'
  | 'DUPLICATE_ID'
  | 'DUPLICATE_DEST'
  | 'MULTIPLE_STREAMS'
  | 'TIMEOUT'
  | 'JOB_CANCELED'
  | 'DONT_LOOKUP'
  | 'I2P_ERROR'
  | (string & {});

export class SamError extends Error {
  readonly result: SamResultCode;
  readonly kv: SamKv;
  constructor(result: SamResultCode, message?: string, kv: SamKv = {}) {
    super(message ?? `SAM error: ${result}`);
    this.name = 'SamError';
    this.result = result;
    this.kv = kv;
  }
}

export class SamProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SamProtocolError';
  }
}

export class SamTimeoutError extends Error {
  constructor(message = 'SAM request timed out') {
    super(message);
    this.name = 'SamTimeoutError';
  }
}

/** An adapter/transport does not support the requested operation. */
export class SamUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SamUnsupportedError';
  }
}

/** Router TCP port unreachable (ECONNREFUSED etc.) — "Router offline" UI state. */
export class RouterOfflineError extends Error {
  constructor(message = 'SAM router unreachable') {
    super(message);
    this.name = 'RouterOfflineError';
  }
}

/**
 * SAM results that are worth retrying: tunnels build slowly (1–10 min), so
 * CANT_REACH_PEER / NO_LEASESET / TIMEOUT are transient by design
 * (research.md, lessons from the samNative connectTo storm).
 */
export function isRetryableSamResult(result: SamResultCode): boolean {
  return (
    result === 'CANT_REACH_PEER' ||
    result === 'PEER_NOT_FOUND' ||
    result === 'NO_LEASESET' ||
    result === 'KEY_NOT_FOUND' ||
    result === 'TIMEOUT'
  );
}

/**
 * Parses one SAM reply line: leading words (no `=`) become the kind,
 * `KEY=VALUE` tokens become the kv map. Tolerates extra whitespace.
 */
export function parseSamLine(line: string): SamReply {
  const kind: string[] = [];
  const kv: SamKv = {};
  for (const token of line.split(/\s+/)) {
    if (token.length === 0) continue;
    const eq = token.indexOf('=');
    if (eq > 0) {
      kv[token.slice(0, eq)] = token.slice(eq + 1);
    } else {
      kind.push(token);
    }
  }
  return { kind: kind.join(' '), kv, raw: line };
}

/** Validates `RESULT=OK`, throwing a typed {@link SamError} otherwise. */
export function expectOk(reply: SamReply, context: string): SamKv {
  const result = reply.kv['RESULT'];
  if (result !== undefined && result !== 'OK') {
    throw new SamError(result, `${context} failed: ${result}`, reply.kv);
  }
  if (result === undefined) {
    throw new SamProtocolError(`${context}: reply without RESULT (${reply.kind})`);
  }
  return reply.kv;
}

/**
 * SAM v3.1 — `DEST REPLY` traegt bei Erfolg KEIN `RESULT=`:
 * i2pd antwortet `DEST REPLY PUB=<pub> PRIV=<priv>`
 * (libi2pd_client/SAM.h, i2pd 2.59.0); der Fehlerfall lautet
 * `DEST REPLY RESULT=I2P_ERROR`. Ein fehlendes RESULT ist hier also kein
 * Fehler — ein explizites, ungleich OK schon.
 */
export function expectOkOptional(reply: SamReply, context: string): SamKv {
  const result = reply.kv['RESULT'];
  if (result !== undefined && result !== 'OK') {
    throw new SamError(result, `${context} failed: ${result}`, reply.kv);
  }
  return reply.kv;
}

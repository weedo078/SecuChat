/**
 * SAM control-plane ops (T013): ControlChannel (request/response over the
 * control socket), DEST GENERATE (SIGNATURE_TYPE=7), SESSION CREATE
 * (STYLE=STREAM, i2cp.leaseSetEncType=6,4) and destination helpers
 * (Base64 → b32 normalization, ported from samNative.ts semantics).
 *
 * Constitution Art. III: helpers return short forms only; never log full
 * destinations.
 */

import type { Bytes, DuplexSocket, OpenSocketOptions, Unsubscribe } from '../adapters/contract.js';
import { encodeLine, LineParser } from './parser.js';
import { buildHelloLine, parseHelloReply } from './hello.js';
import {
  SamProtocolError,
  SamTimeoutError,
  expectOk,
  expectOkOptional,
  parseSamLine,
  type DestReply,
  type NamingReply,
  type SamReply,
  type SessionStatus
} from './types.js';

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/**
 * i2pd legt eine Session erst an, wenn der Router bereit ist (LeaseSet +
 * erster Outbound-Tunnel) — auf einem frischen Router dauert das deutlich
 * laenger als die 30 s der ControlChannel.
 */
const SESSION_CREATE_TIMEOUT_MS = 70_000;

export interface ControlChannelOptions {
  requestTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (reply: SamReply) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Strictly sequential request/response channel over the SAM control socket.
 * SAM replies in request order, so a FIFO queue with one outstanding write is
 * the safe contract.
 */
export class ControlChannel {
  private readonly parser = new LineParser();
  private readonly pending: PendingRequest[] = [];
  private closed = false;
  private closeListeners: Array<(err?: Error) => void> = [];
  private readonly requestTimeoutMs: number;
  private readonly offData: Unsubscribe;
  private readonly offEnd: Unsubscribe;
  private readonly offError: Unsubscribe;
  private readonly socket: DuplexSocket;

  constructor(socket: DuplexSocket, opts: ControlChannelOptions = {}) {
    this.socket = socket;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.offData = socket.onData((chunk: Bytes) => this.onChunk(chunk));
    this.offEnd = socket.onEnd(() => this.handleClose(undefined));
    this.offError = socket.onError((err) => this.handleClose(err));
  }

  /** Sends one request line and resolves with the next reply line. */
  request(line: string, timeoutMs = this.requestTimeoutMs): Promise<SamReply> {
    if (this.closed) {
      return Promise.reject(new SamProtocolError('control channel is closed'));
    }
    return new Promise<SamReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.pending.findIndex((p) => p.timer === timer);
        if (idx >= 0) {
          const [p] = this.pending.splice(idx, 1);
          p.reject(new SamTimeoutError(`SAM request timed out after ${timeoutMs}ms: ${firstToken(line)}`));
        }
      }, timeoutMs);
      this.pending.push({ resolve, reject, timer });
      try {
        this.socket.write(encodeLine(line));
      } catch (err) {
        const idx = this.pending.findIndex((p) => p.timer === timer);
        if (idx >= 0) {
          const [p] = this.pending.splice(idx, 1);
          clearTimeout(p.timer);
          p.reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });
  }

  onClosed(listener: (err?: Error) => void): Unsubscribe {
    this.closeListeners.push(listener);
    return () => {
      this.closeListeners = this.closeListeners.filter((l) => l !== listener);
    };
  }

  /** Whether the underlying socket is gone. */
  get isClosed(): boolean {
    return this.closed;
  }

  destroy(): void {
    if (!this.closed) this.handleClose(undefined);
    this.offData();
    this.offEnd();
    this.offError();
    try {
      this.socket.destroy();
    } catch {
      /* idempotent */
    }
  }

  private onChunk(chunk: Bytes): void {
    let lines: string[];
    try {
      lines = this.parser.push(chunk);
    } catch (err) {
      // Oversized/malformed router output — the channel is unusable.
      this.handleClose(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    for (const line of lines) {
      if (line.length === 0) continue;
      const reply = parseSamLine(line);
      const next = this.pending.shift();
      if (!next) {
        // Unsolicited reply — protocol violation worth surfacing.
        continue;
      }
      clearTimeout(next.timer);
      next.resolve(reply);
    }
  }

  private handleClose(err?: Error): void {
    if (this.closed) return;
    this.closed = true;
    while (this.pending.length > 0) {
      const p = this.pending.shift();
      if (p) {
        clearTimeout(p.timer);
        p.reject(
          new SamProtocolError(
            err ? `control socket error: ${err.message}` : 'control socket closed with pending request'
          )
        );
      }
    }
    for (const l of [...this.closeListeners]) l(err);
    this.closeListeners = [];
  }
}

/** Sends `HELLO VERSION` and returns the negotiated reply (never > 3.1). */
export async function performHello(
  control: ControlChannel,
  opts: { min?: string; max?: string; line?: string } = {}
): Promise<HelloReplyResult> {
  const reply = await control.request(opts.line ?? buildHelloLine(opts));
  return parseHelloReply(reply);
}

export interface HelloReplyResult {
  version: string;
  kv: Record<string, string>;
}

/** `DEST GENERATE SIGNATURE_TYPE=7` (Ed25519, Spec 001 Edge Cases). */
export async function destGenerate(
  control: ControlChannel,
  opts: { signatureType?: string } = {}
): Promise<DestReply> {
  const sig = opts.signatureType ?? '7';
  const reply = await control.request(`DEST GENERATE SIGNATURE_TYPE=${sig}`);
  expectOkOptional(reply, 'DEST GENERATE');
  const pub = reply.kv['PUB'];
  const priv = reply.kv['PRIV'];
  if (!pub || !priv) {
    throw new SamProtocolError('DEST REPLY missing PUB/PRIV');
  }
  return { pubB64: pub, privB64: priv, kv: reply.kv };
}

export interface SessionCreateOptions {
  id: string;
  destPrivB64: string;
  /**
   * Oeffentlicher Schluessel, falls bekannt (wiederhergestellte Identitaet).
   * i2pd beantwortet SESSION CREATE mit den PRIVATEN Keys — die oeffentliche
   * Destination kommt deshalb aus DEST GENERATE (also von hier).
   */
  destPubB64?: string;
  options?: Record<string, string>;
}

/** `SESSION CREATE STYLE=STREAM ID=securechat DESTINATION=<priv> i2cp.leaseSetEncType=6,4` */
export async function sessionCreate(control: ControlChannel, opts: SessionCreateOptions): Promise<SessionStatus> {
  const parts = [
    'SESSION CREATE',
    'STYLE=STREAM',
    `ID=${opts.id}`,
    `DESTINATION=${opts.destPrivB64}`
  ];
  // Default option set per data-model.md; caller-provided options are appended.
  const options = { 'i2cp.leaseSetEncType': '6,4', ...opts.options };
  for (const [k, v] of Object.entries(options)) parts.push(`${k}=${v}`);
  // Eigenes Timeout: der Default (30 s) bricht auf einem frischen Router
  // ab, bevor i2pd die Session angelegt hat — der Retry laeuft dann in
  // DUPLICATED_ID (die Session existiert ja schon).
  const reply = await control.request(parts.join(' '), SESSION_CREATE_TIMEOUT_MS);
  expectOk(reply, 'SESSION CREATE');
  // i2pd 2.59: "SESSION STATUS RESULT=OK DESTINATION=%s" (libi2pd_client/SAM.h).
  // Manche mobilen SAM-Implementierungen antworten stattdessen mit "DEST".
  // Achtung: i2pd beantwortet SESSION CREATE mit "SESSION STATUS RESULT=OK
  // DESTINATION=<private Keys>" (SAM.cpp:516) — das ist NICHT die oeffentliche
  // Destination. Verlaessliche Quelle ist der vom Aufrufer uebergebene
  // oeffentliche Schluessel (aus DEST GENERATE); der Reply-Wert wird nur
  // genommen, wenn er gerade NICHT der private Schluessel ist.
  const replyDest = reply.kv['DESTINATION'] ?? reply.kv['DEST'] ?? '';
  const dest = opts.destPubB64 ?? (replyDest === opts.destPrivB64 ? '' : replyDest);
  if (!dest) throw new SamProtocolError('SESSION STATUS without public destination');
  return { id: opts.id, destB64: dest, kv: reply.kv };
}

/** `NAMING LOOKUP NAME=<b32>` → destination base64. */
export async function namingLookup(control: ControlChannel, name: string): Promise<NamingReply> {
  const reply = await control.request(`NAMING LOOKUP NAME=${name}`);
  expectOk(reply, 'NAMING LOOKUP');
  const value = reply.kv['VALUE'];
  if (!value) throw new SamProtocolError('NAMING REPLY without VALUE');
  return { name, destB64: value, kv: reply.kv };
}

// ---------------------------------------------------------------------------
// Destination helpers (ported semantics from app/src/services/samNative.ts)
// ---------------------------------------------------------------------------

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/**
 * SHA-256 over the destination bytes → lowercase base32 + `.b32.i2p`.
 * Accepts I2P-modified base64 (`-` for `+`, `~` for `/`) and standard base64.
 * Returns null when the input already looks like a b32 address.
 */
export async function destB64ToB32(destB64: string): Promise<string | null> {
  if (!destB64) return null;
  // Heuristic (mirrors samNative.destinationToB32): full destinations are 400+
  // chars; b32 addresses are 52 chars. Never double-convert.
  if (destB64.length < 200) return null;
  if (!/[A-Za-z0-9+/~-]/.test(destB64)) return null;
  const bytes = base64ToBytes(destB64);
  if (!bytes) return null;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return toBase32(new Uint8Array(digest)) + '.b32.i2p';
}

/** True when the value looks like a `<52 chars>.b32.i2p` address. */
export function isB32Address(value: string): boolean {
  return /^[a-z2-7]{52}\.b32\.i2p$/i.test(value);
}

/** Normalizes b64 destination → b32; passes b32 through unchanged. */
export async function normalizePeerAddress(peer: string): Promise<string> {
  if (isB32Address(peer)) return peer.toLowerCase();
  const b32 = await destB64ToB32(peer);
  return b32 ?? peer;
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    // I2P-modified base64 → standard alphabet, pad, then atob.
    const normalized = value.replace(/-/g, '+').replace(/~/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function toBase32(data: Uint8Array): string {
  let output = '';
  let bits = 0;
  let value = 0;
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function firstToken(line: string): string {
  return line.split(/\s+/)[0] ?? line;
}

export type { OpenSocketOptions };

/**
 * Mock SAM router — stellt die SAM-v3.1-Semantik von i2pd im Speicher nach:
 * HELLO VERSION, DEST GENERATE (SIGNATURE_TYPE), SESSION CREATE (STYLE=STREAM),
 * NAMING LOOKUP, STREAM CONNECT/ACCEPT (separate Stream-Sockets, SILENT=false,
 * Peer-Destination-Zeile vor den Nutzdaten), nur `\n`, Lazy-LeaseSet
 * (CONNECT zur eigenen Destination → publishAttempts++).
 *
 * Er dient (a) als Router für die In-Memory-Wire-Suite und (b) als
 * Referenz-Server für den Node-TCP-Adapter (mock-tcp-router.ts).
 */

import type { Bytes, DuplexSocket } from '../src/adapters/contract.js';
import { LineParser, encodeLine } from '../src/sam/parser.js';
import { parseSamLine } from '../src/sam/types.js';
import { MemSocket, flushMicrotasks } from './in-memory-socket.js';

export interface MockSession {
  id: string;
  pubB64: string;
  privB64: string;
  b32: string;
  options: Record<string, string>;
}

interface ConnCtx {
  conn: DuplexSocket;
  parser: LineParser;
  kind: 'undecided' | 'control' | 'dial' | 'accept' | 'raw';
  sessionId?: string;
  peerPubB64?: string;
  b32?: string;
}

interface Acceptor {
  sessionId: string;
  ctx: ConnCtx;
}

interface RouterConn {
  ctx: ConnCtx;
  socket: DuplexSocket;
}

export function i2pStyleB64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin);
  // I2P-modified base64: '-' statt '+', '~' statt '/', kein Padding.
  return b64.replace(/\+/g, '-').replace(/\//g, '~').replace(/=+$/, '');
}

export async function sha256Bytes(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return new Uint8Array(digest);
}

/** Dekodiert I2P-modifiziertes Base64 ('-'→'+', '~'→'/', kein Padding). */
export function decodeI2pB64(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/~/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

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

/** Destination (I2P-b64) → b32-Adresse, identisch zur Client-Normalisierung. */
export async function b32FromDestB64(pubB64: string): Promise<string> {
  const bytes = decodeI2pB64(pubB64);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return `${toBase32(new Uint8Array(digest))}.b32.i2p`;
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

export class MockSamRouter {
  readonly sessions = new Map<string, MockSession>();
  private readonly privToPub = new Map<string, { pub: string; b32: string }>();
  readonly b32Index = new Map<string, string>(); // b32 → pubB64
  private readonly conns: RouterConn[] = [];
  private readonly acceptors = new Map<string, Acceptor[]>(); // sessionId → armed accept sockets
  private readonly privToSession = new Map<string, string>(); // priv → sessionId

  isDown = false;
  publishAttempts = 0;
  lastSignatureType: string | null = null;
  lastSessionOptions: Record<string, string> | null = null;
  duplicateIdRejected = 0;

  /** Accepts a raw connection (in-memory socket or wrapped TCP socket). */
  handleConn(conn: DuplexSocket): void {
    if (this.isDown) {
      conn.destroy();
      return;
    }
    const ctx: ConnCtx = { conn, parser: new LineParser(), kind: 'undecided' };
    const entry: RouterConn = { ctx, socket: conn };
    this.conns.push(entry);
    conn.onData((chunk: Bytes) => {
      void this.onChunk(ctx, chunk);
    });
    conn.onEnd(() => {
      this.teardown(entry);
    });
    conn.onError(() => {
      this.teardown(entry);
    });
  }

  private teardown(entry: RouterConn): void {
    const idx = this.conns.indexOf(entry);
    if (idx >= 0) this.conns.splice(idx, 1);
    const ctx = entry.ctx;
    if (ctx.kind === 'accept' && ctx.sessionId) {
      const queue = this.acceptors.get(ctx.sessionId);
      if (queue) {
        const pos = queue.findIndex((a) => a.ctx === ctx);
        if (pos >= 0) queue.splice(pos, 1);
      }
    }
  }

  private async onChunk(ctx: ConnCtx, chunk: Bytes): Promise<void> {
    if (this.isDown) return;
    if (ctx.kind === ('raw' as ConnCtx['kind'])) {
      this.forwardRaw(ctx, chunk);
      return;
    }
    let lines: string[];
    try {
      lines = ctx.parser.push(chunk);
    } catch {
      ctx.conn.destroy();
      return;
    }
    for (const line of lines) {
      if (line.length === 0) continue;
      const consumed = await this.onLine(ctx, line);
      if (!consumed) break; // switched to raw mode
    }
    if (ctx.kind === ('raw' as ConnCtx['kind'])) {
      const rest = ctx.parser.drainBuffered();
      if (rest.length > 0) this.forwardRaw(ctx, rest);
    }
  }

  /** Returns false when the conn switched to raw mode this line. */
  private async onLine(ctx: ConnCtx, line: string): Promise<boolean> {
    const reply = parseSamLine(line);
    switch (reply.kind) {
      case 'HELLO VERSION': {
        // i2pd echoes the highest mutually supported version — cap 3.1.
        this.reply(ctx, 'HELLO REPLY RESULT=OK VERSION=3.1');
        return true;
      }
      case 'DEST GENERATE': {
        this.lastSignatureType = reply.kv['SIGNATURE_TYPE'] ?? null;
        const dest = await this.generateDestination(reply.kv['SIGNATURE_TYPE']);
        this.privToPub.set(dest.privB64, { pub: dest.pubB64, b32: dest.b32 });
        this.b32Index.set(dest.b32, dest.pubB64);
        // i2pd 2.59: "DEST REPLY PUB=%s PRIV=%s" — OHNE RESULT= (libi2pd_client/SAM.h).
        this.reply(ctx, `DEST REPLY PUB=${dest.pubB64} PRIV=${dest.privB64}`);
        return true;
      }
      case 'SESSION CREATE': {
        const id = reply.kv['ID'] ?? '';
        if (this.sessions.has(id)) {
          this.duplicateIdRejected++;
          this.reply(ctx, 'SESSION STATUS RESULT=DUPLICATE_ID');
          return true;
        }
        const destPriv = reply.kv['DESTINATION'] ?? '';
        const known = this.privToPub.get(destPriv);
        const { options, ...rest } = reply.kv;
        const session: MockSession = known
          ? { id, pubB64: known.pub, privB64: destPriv, b32: known.b32, options: rest }
          : await this.synthesizeSession(id, destPriv);
        session.options = rest;
        this.sessions.set(id, session);
        this.b32Index.set(session.b32, session.pubB64);
        this.privToPub.set(session.privB64, { pub: session.pubB64, b32: session.b32 });
        this.privToSession.set(session.privB64, id);
        this.lastSessionOptions = session.options;
        // i2pd 2.59: "SESSION STATUS RESULT=OK DESTINATION=%s" (libi2pd_client/SAM.h).
        this.reply(ctx, `SESSION STATUS RESULT=OK DESTINATION=${session.pubB64}`);
        return true;
      }
      case 'NAMING LOOKUP': {
        const name = (reply.kv['NAME'] ?? '').toLowerCase();
        const pub = this.b32Index.get(name);
        if (pub) this.reply(ctx, `NAMING REPLY RESULT=OK VALUE=${pub}`);
        else this.reply(ctx, 'NAMING REPLY RESULT=KEY_NOT_FOUND');
        return true;
      }
      case 'STREAM CONNECT': {
        return await this.onStreamConnect(ctx, reply.kv['ID'] ?? '', reply.kv['DESTINATION'] ?? '');
      }
      case 'STREAM ACCEPT': {
        ctx.kind = 'accept';
        ctx.sessionId = reply.kv['ID'] ?? '';
        this.reply(ctx, 'STREAM STATUS RESULT=OK');
        const queue = this.acceptors.get(ctx.sessionId) ?? [];
        queue.push({ sessionId: ctx.sessionId, ctx });
        this.acceptors.set(ctx.sessionId, queue);
        return true;
      }
      default:
        // Unknown/garbage line: tolerate silently (robustness of the suite itself).
        return true;
    }
  }

  private async onStreamConnect(ctx: ConnCtx, sessionId: string, destB64: string): Promise<boolean> {
    const source = this.sessions.get(sessionId);
    if (!source) {
      this.reply(ctx, 'STREAM STATUS RESULT=I2P_ERROR');
      return true;
    }
    // LeaseSet-Publish-Tracking: Loopback-CONNECT zur eigenen Destination.
    if (destB64 === source.pubB64) this.publishAttempts++;
    // Ziel-Session anhand der Destination finden.
    let targetSession: MockSession | null = null;
    for (const session of this.sessions.values()) {
      if (session.pubB64 === destB64) {
        targetSession = session;
        break;
      }
    }
    const queue = targetSession ? (this.acceptors.get(targetSession.id) ?? []) : [];
    const acceptor = queue.shift();
    if (!targetSession || !acceptor) {
      this.reply(ctx, 'STREAM STATUS RESULT=CANT_REACH_PEER');
      return true;
    }
    this.acceptors.set(targetSession.id, queue);
    // Dialer: STATUS OK, dann raw. Acceptor: Peer-Destination-Zeile, dann raw.
    ctx.kind = 'dial';
    ctx.sessionId = sessionId;
    ctx.peerPubB64 = targetSession.pubB64;
    ctx.b32 = targetSession.b32;
    acceptor.ctx.kind = 'raw';
    this.reply(ctx, 'STREAM STATUS RESULT=OK');
    this.reply(acceptor.ctx, `${source.pubB64}`);
    this.pipe(ctx, acceptor.ctx);
    return false;
  }

  /** Connects two established raw-mode stream contexts. */
  private pipe(a: ConnCtx, b: ConnCtx): void {
    const aConn = a.conn;
    const bConn = b.conn;
    aConn.onData((chunk) => {
      try {
        bConn.write(chunk);
      } catch {
        aConn.destroy();
        bConn.destroy();
      }
    });
    bConn.onData((chunk) => {
      try {
        aConn.write(chunk);
      } catch {
        aConn.destroy();
        bConn.destroy();
      }
    });
    aConn.onEnd(() => {
      try {
        bConn.end();
      } catch {
        /* already gone */
      }
    });
    bConn.onEnd(() => {
      try {
        aConn.end();
      } catch {
        /* already gone */
      }
    });
  }

  private forwardRaw(ctx: ConnCtx, chunk: Bytes): void {
    // Raw mode data is forwarded by the pipe handlers; this only happens for
    // stray bytes left before pairing — drop them (router would too).
    void ctx;
    void chunk;
  }

  private reply(ctx: ConnCtx, line: string): void {
    try {
      ctx.conn.write(encodeLine(line));
    } catch {
      ctx.conn.destroy();
    }
  }

  // ------------------------------------------------------------- identity

  async generateDestination(signatureType?: string): Promise<{ pubB64: string; privB64: string; b32: string }> {
    void signatureType;
    // Realistische Ed25519-Destinationsgröße (~384 Bytes), damit die
    // b32-Heuristik (>= 200 Zeichen, wie in samNative.ts) greift.
    const privB64 = i2pStyleB64(randomBytes(384));
    // Deterministische Ableitung pub(priv) — wie ein echter Router, der aus
    // dem privaten Destination-Key immer denselben Public Key rekonstruiert.
    const pubB64 = await this.derivePubFromPriv(privB64);
    return { pubB64, privB64, b32: await this.computeB32(pubB64) };
  }

  /** pub = 12 × SHA-256(priv:i) → 384 Bytes, deterministisch. */
  private async derivePubFromPriv(privB64: string): Promise<string> {
    const blocks: number[] = [];
    for (let i = 0; i < 12; i++) {
      const digest = await sha256Bytes(`${privB64}:${i}`);
      for (const b of digest) blocks.push(b);
    }
    return i2pStyleB64(new Uint8Array(blocks));
  }

  private async synthesizeSession(id: string, destPriv: string): Promise<MockSession> {
    // Restore-Fall (Router hat den Key nie gesehen): dieselbe deterministische
    // Ableitung wie bei DEST GENERATE → identische Destination nach Restart.
    const pubB64 = await this.derivePubFromPriv(destPriv);
    return { id, pubB64, privB64: destPriv, b32: await this.computeB32(pubB64), options: {} };
  }

  async computeB32(pubB64: string): Promise<string> {
    // Wie i2pd/Client: SHA-256 über die DEKODIERTEN Destination-Bytes → Base32.
    const bytes = decodeI2pB64(pubB64);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return `${toBase32(new Uint8Array(digest))}.b32.i2p`;
  }

  // ------------------------------------------------------------ lifecycle

  /** Simulates a router crash: kills every client connection. */
  async down(): Promise<void> {
    this.isDown = true;
    for (const { socket } of [...this.conns]) {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
    this.conns.length = 0;
    await flushMicrotasks();
  }

  /** FixtureRouter alias. */
  async crash(): Promise<void> {
    await this.down();
  }

  /** Router back online (fresh process — sessions/registries are gone). */
  async up(): Promise<void> {
    this.isDown = false;
    this.sessions.clear();
    this.acceptors.clear();
    this.privToSession.clear();
    this.privToPub.clear();
    this.b32Index.clear();
    this.duplicateIdRejected = 0;
    this.publishAttempts = 0;
    await flushMicrotasks();
  }

  /** FixtureRouter alias. */
  async restart(): Promise<void> {
    await this.up();
  }

  /** Registers a session directly (test seeding) — returns pub/b32. */
  async seedSession(id: string): Promise<MockSession> {
    const dest = await this.generateDestination('7');
    const session: MockSession = { id, pubB64: dest.pubB64, privB64: dest.privB64, b32: dest.b32, options: {} };
    this.sessions.set(id, session);
    this.privToPub.set(session.privB64, { pub: session.pubB64, b32: session.b32 });
    this.b32Index.set(session.b32, session.pubB64);
    return session;
  }
}

/** In-memory transport factory wired to a mock router. */
export function createMemorySocketFactory(router: MockSamRouter) {
  return {
    async openSocket(): Promise<DuplexSocket> {
      const [client, server] = MemSocket.createPair('client', 'router');
      router.handleConn(server);
      return client;
    },
    async probe(): Promise<boolean> {
      return !router.isDown;
    }
  };
}

export { MemSocket, flushMicrotasks };

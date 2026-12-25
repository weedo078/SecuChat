/**
 * SamClient — the ONE shared session orchestrator (US2 + US3).
 *
 * Lifecycle (data-model.md):
 *   offline → (TCP ok) → initializing → (SESSION OK + publishLeaseSet) → ready
 *   ready   → (socket error) → reconnecting → (Backoff ≤ 60 s + Jitter) → initializing
 *   App start with router unreachable → offline + 5-s-poll (US2 acceptance 2).
 *
 * Robustness (FR-005): capped backoff, outbox replays each msg.id exactly once,
 * no connect storms (one drain per trigger — lesson from samNative.ts).
 * Ack: every inbound `msg` is answered in-band with an `ack` envelope carrying
 * the same id (US3).
 *
 * Anonymity (Art. III): this class never logs destinations or payloads; pass a
 * `log` sink that prints b32 prefixes only.
 */

import type {
  CreateSessionOptions,
  SamTransport,
  StreamConn,
  Unsubscribe
} from './adapters/contract.js';
import { ContactStreamCache } from './sam/stream.js';
import { normalizePeerAddress, destB64ToB32 } from './sam/session.js';
import { encodeEnvelope, NdjsonFramer } from './framing/ndjson.js';
import { makeEnvelope, type Envelope } from './framing/envelope.js';
import { Backoff, createSleep, realtimeTimers, type BackoffOptions, type SleepFn, type TimerHandle, type Timers } from './resilience/backoff.js';
import { Outbox, type OutboxItem, type OutboxOptions } from './resilience/outbox.js';
import { RouterOfflineError, SamError, type SessionStatus } from './sam/types.js';

export const DEFAULT_SESSION_ID = 'securechat';
export const OFFLINE_POLL_MS = 5000;
const ACCEPT_RETRY_MS = 500;
const CONNECT_TIMEOUT_MS = 30_000;

export type SamClientStatus = 'offline' | 'initializing' | 'ready' | 'reconnecting';

export type SamClientEvent =
  | { kind: 'status'; status: SamClientStatus; detail?: string }
  | { kind: 'ready'; destB64: string; b32: string }
  | { kind: 'destination-generated'; privB64: string; destB64: string; b32: string }
  | { kind: 'message'; from: string; envelope: Envelope }
  | { kind: 'ack'; msgId: string; from?: string }
  | { kind: 'sent'; msgId: string; peerB32: string }
  | { kind: 'send-failed'; msgId: string; peerB32: string; error: string }
  | { kind: 'error'; error: Error; fatal: boolean };

export interface SamClientOptions {
  transport: SamTransport;
  /** SAM session id (nickname). Default `securechat`. */
  sessionId?: string;
  /** Restored identity (encrypted storage lives in the apps, Art. IV). */
  destPrivB64?: string;
  destPubB64?: string;
  /** b32/b64 → destB64. Default: SAM NAMING LOOKUP (line transports). */
  lookup?: (peer: string) => Promise<string>;
  backoff?: BackoffOptions;
  timers?: Timers;
  /** Persistence for the outbox (SQLite / Capacitor Preferences). */
  outbox?: OutboxOptions;
  offlinePollMs?: number;
  /** Signature type id for DEST GENERATE; spec 001 mandates 7. */
  signatureType?: string;
  /**
   * Extra I2CP-Optionen fuer SESSION CREATE — unveraendert weitergereicht.
   *
   * Spec 003: i2pd beantwortet SESSION CREATE erst, wenn die Destination
   * "ready" ist (libi2pd_client/SAM.cpp:472-479). IsReady() verlangt ein
   * LeaseSet UND mindestens einen Outbound-Tunnel (libi2pd/Destination.h:151).
   * Beides entsteht ohne I2P-Netz nur mit Null-Hop-Tunneln:
   * `inbound.length=0` / `outbound.length=0` (libi2pd/TunnelPool.cpp:669,
   * libi2pd/Tunnel.cpp:1024-1040). Nur der Interop-Nachweis nutzt das —
   * die Apps bleiben bei Real-Tunnels (Default).
   */
  sessionOptions?: Record<string, string>;
  onEvent?: (event: SamClientEvent) => void;
  /** Privacy-safe sink; receive only short forms here (Art. III). */
  log?: (level: 'log' | 'warn' | 'error', msg: string) => void;
}

export class SamClient {
  private readonly transport: SamTransport;
  private readonly sessionId: string;
  private readonly timers: Timers;
  private readonly sleep: SleepFn;
  private readonly backoff: Backoff;
  private readonly offlinePollMs: number;
  private readonly signatureType: string;
  private readonly sessionOptions: Record<string, string> | undefined;
  private readonly outbox: Outbox;
  private readonly onEventHandler?: (event: SamClientEvent) => void;
  private readonly log: (level: 'log' | 'warn' | 'error', msg: string) => void;

  private statusValue: SamClientStatus = 'offline';
  private running = false;
  private stopRequested = false;
  private generation = 0;
  private offBroken: Unsubscribe | null = null;
  private pollTimer: TimerHandle | null = null;
  private everReady = false;
  private draining = false;
  private streams: ContactStreamCache | null = null;
  private acceptActive = false;
  private readonly attachedStreams = new WeakSet<StreamConn>();
  private drainRetryTimer: TimerHandle | null = null;
  private readonly drainBackoff = new Backoff({
    stepsMs: [250, 1000, 5000, 15000, 30000, 60_000],
    capMs: 60_000,
    jitter: 0.1
  });

  private destPrivB64: string | undefined;
  private destPubB64: string | undefined;
  private destB32: string | null = null;

  constructor(opts: SamClientOptions) {
    this.transport = opts.transport;
    this.sessionId = opts.sessionId ?? DEFAULT_SESSION_ID;
    this.timers = opts.timers ?? realtimeTimers;
    this.sleep = createSleep(this.timers);
    this.backoff = new Backoff(opts.backoff);
    this.offlinePollMs = opts.offlinePollMs ?? OFFLINE_POLL_MS;
    this.signatureType = opts.signatureType ?? '7';
    this.sessionOptions = opts.sessionOptions;
    this.outbox = new Outbox(opts.outbox);
    this.onEventHandler = opts.onEvent;
    this.log = opts.log ?? (() => undefined);
    this.destPrivB64 = opts.destPrivB64;
    this.destPubB64 = opts.destPubB64;
    this.lookupFn = opts.lookup;
  }

  // ------------------------------------------------------------------ state

  get status(): SamClientStatus {
    return this.statusValue;
  }

  get destinationB64(): string | null {
    return this.destPubB64 ?? null;
  }

  get destinationB32(): string | null {
    return this.destB32;
  }

  get outboxSize(): number {
    return this.outbox.size;
  }

  private setStatus(status: SamClientStatus, detail?: string): void {
    if (this.statusValue === status) return;
    this.statusValue = status;
    this.emit({ kind: 'status', status, detail });
  }

  private emit(event: SamClientEvent): void {
    try {
      this.onEventHandler?.(event);
    } catch {
      /* listener errors must not kill the client */
    }
  }

  // ------------------------------------------------------------------- main

  /** Idempotent start. Loads the outbox and enters the connect loop. */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.stopRequested = false;
    this.generation++;
    const gen = this.generation;
    await this.outbox.load().catch(() => undefined);
    this.offBroken = this.transport.onBroken((err) => this.handleBroken(err));
    void this.connectLoop(gen, true);
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.stopRequested = true;
    this.running = false;
    this.generation++;
    this.offBroken?.();
    this.offBroken = null;
    if (this.pollTimer !== null) {
      this.timers.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.drainRetryTimer !== null) {
      this.timers.clearTimeout(this.drainRetryTimer);
      this.drainRetryTimer = null;
    }
    this.sleep.cancelAll();
    this.streams?.clear();
    this.acceptActive = false;
    this.setStatus('offline', 'stopped');
    await this.transport.close().catch(() => undefined);
  }

  // ----------------------------------------------------------- connect loop

  private async connectLoop(gen: number, initial: boolean): Promise<void> {
    if (!this.isCurrent(gen)) return;
    this.setStatus('initializing');
    try {
      await this.establish();
      if (!this.isCurrent(gen)) return;
      this.everReady = true;
      this.backoff.reset();
      this.setStatus('ready');
      this.startAcceptLoop(gen);
      void this.drainOutbox();
    } catch (err) {
      if (!this.isCurrent(gen)) return;
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ kind: 'error', error: err instanceof Error ? err : new Error(message), fatal: false });
      if (initial && !this.everReady && err instanceof RouterOfflineError) {
        // US2-2: app start with router down → offline + 5 s poll.
        this.setStatus('offline', message);
        this.schedulePoll(gen);
      } else {
        // US2-1: capped backoff rebuild.
        this.setStatus('reconnecting', message);
        const delay = this.backoff.next();
        await this.sleep(delay);
        if (!this.isCurrent(gen)) return;
        void this.connectLoop(gen, false);
      }
    }
  }

  private schedulePoll(gen: number): void {
    if (!this.isCurrent(gen) || this.pollTimer !== null) return;
    this.pollTimer = this.timers.setTimeout(() => {
      this.pollTimer = null;
      if (!this.isCurrent(gen)) return;
      void this.connectLoop(gen, true);
    }, this.offlinePollMs);
  }

  private handleBroken(err?: Error): void {
    if (!this.running) return;
    // Bump the generation so a possibly still-running connectLoop/establish
    // (initializing state) dies at its next checkpoint instead of racing this
    // new loop into a duplicate SESSION CREATE.
    const gen = ++this.generation;
    if (this.statusValue === 'ready' || this.statusValue === 'initializing') {
      this.setStatus('reconnecting', err?.message ?? 'control plane lost');
      this.streams?.clear();
      this.acceptActive = false;
      // FR-005: gedeckelter Backoff statt sofortigem Neuversuch. Ohne
      // Wartezeit dreht der Loop, sobald der Router nicht antwortet — der
      // CI-Lauf 51829102864 produzierte 100 MB Log voller
      // "status -> reconnecting" im Millisekunden-Takt.
      void this.reconnectWithBackoff(gen);
    }
  }

  private async reconnectWithBackoff(gen: number): Promise<void> {
    const delay = this.backoff.next();
    await this.sleep(delay);
    if (!this.isCurrent(gen)) return;
    void this.connectLoop(gen, false);
  }

  private async establish(): Promise<void> {
    const probe = await this.transport.probe();
    if (!probe) throw new RouterOfflineError();

    let priv: string;
    let pub: string;
    const restoredPriv = this.destPrivB64;
    const restoredPub = this.destPubB64;
    if (!restoredPriv) {
      const dest = await this.transport.destGenerate({ signatureType: this.signatureType });
      priv = dest.privB64;
      pub = dest.pubB64;
      this.destPrivB64 = priv;
      this.destPubB64 = pub;
      this.destB32 = await normalizePeerAddress(pub);
      // The app must persist this (encrypted, Art. IV) — emit for the listener.
      this.emit({ kind: 'destination-generated', privB64: priv, destB64: pub, b32: this.destB32 });
    } else {
      priv = restoredPriv;
      pub = restoredPub ?? '';
    }
    const createOpts: CreateSessionOptions = { id: this.sessionId, destPrivB64: priv };
    if (pub) createOpts.destPubB64 = pub;
    // Spec 003: Session-Optionen (z. B. Null-Hop-Tunnel) unveraendert durchreichen.
    if (this.sessionOptions) createOpts.options = { ...this.sessionOptions };
    let status: SessionStatus;
    try {
      status = await this.transport.createSession(createOpts);
    } catch (err) {
      // i2pd meldet DUPLICATED_ID, wenn die Session-ID schon existiert: das
      // passiert, wenn der erste SESSION CREATE nur die Antwort verpasst hat.
      // Die Session ist dann bereits aktiv und wird weiterverwendet.
      if (err instanceof SamError && err.result === 'DUPLICATED_ID') {
        status = { id: this.sessionId, destB64: pub, kv: {} };
      } else {
        throw err;
      }
    }
    // i2pd beantwortet SESSION CREATE mit den PRIVATEN Keys ("SESSION STATUS
    // ... DESTINATION=<priv>", SAM.cpp:516). Die oeffentliche Destination stammt
    // aus DEST GENERATE (pub) — der Reply darf sie nicht ueberschreiben, sonst
    // waere die eigene b32 falsch und der private Key laege im ready-Event.
    pub = pub || status.destB64;
    this.destPubB64 = pub;
    this.destB32 = await normalizePeerAddress(pub);

    // i2pd publishes LeaseSet lazily — force it so passive peers can find us.
    await this.transport.publishLeaseSet?.().catch(() => false);

    this.streams = new ContactStreamCache({
      dial: (destB64) => this.transport.streamConnect({ destB64, timeoutMs: CONNECT_TIMEOUT_MS }),
      lookup: this.lookup
    });
  }

  private get lookup(): (peer: string) => Promise<string> {
    if (this.lookupFn) return this.lookupFn;
    return async (peer: string) => {
      const reply = await this.transport.namingLookup(peer);
      return reply.destB64;
    };
  }

  private lookupFn?: (peer: string) => Promise<string>;

  /** Injects a contact-store-based resolver (capacitor transports have no NAMING LOOKUP). */
  setLookup(fn: (peer: string) => Promise<string>): void {
    this.lookupFn = fn;
    this.streams = new ContactStreamCache({
      dial: (destB64) => this.transport.streamConnect({ destB64, timeoutMs: CONNECT_TIMEOUT_MS }),
      lookup: this.lookup
    });
  }

  private isCurrent(gen: number): boolean {
    return this.running && !this.stopRequested && gen === this.generation;
  }

  // ------------------------------------------------------------ accept loop

  /** Arms accepts while ready; each inbound stream is framed and auto-acked. */
  private startAcceptLoop(gen: number): void {
    if (this.acceptActive) return;
    this.acceptActive = true;
    void this.acceptLoop(gen);
  }

  private async acceptLoop(gen: number): Promise<void> {
    while (this.isCurrent(gen) && this.statusValue === 'ready') {
      let conn: StreamConn;
      try {
        conn = await this.transport.streamAccept();
      } catch (err) {
        if (!this.isCurrent(gen)) break;
        if (this.statusValue !== 'ready') break;
        this.log('warn', `accept failed: ${err instanceof Error ? err.message : String(err)}`);
        await this.sleep(ACCEPT_RETRY_MS);
        continue;
      }
      if (!this.isCurrent(gen)) {
        conn.destroy();
        break;
      }
      // Accept side knows the peer destination (SILENT=false dest line) —
      // normalize to b32 so message handlers see the same key shape everywhere.
      let peerB32 = conn.peerB32 ?? undefined;
      if (!peerB32 && conn.peerB64) {
        peerB32 = (await destB64ToB32(conn.peerB64)) ?? undefined;
      }
      this.attachInboundStream(conn, peerB32);
    }
    this.acceptActive = false;
  }

  private attachInboundStream(conn: StreamConn, knownPeerB32?: string): void {
    if (this.attachedStreams.has(conn)) return;
    this.attachedStreams.add(conn);
    const framer = new NdjsonFramer();
    const fromB32 = conn.peerB32 ?? knownPeerB32 ?? null;
    conn.onData((chunk) => {
      let envelopes: Envelope[];
      try {
        envelopes = framer.push(chunk);
      } catch (err) {
        this.log('warn', `bad frame on inbound stream: ${err instanceof Error ? err.message : String(err)}`);
        conn.destroy();
        return;
      }
      for (const envelope of envelopes) this.handleInboundEnvelope(conn, envelope, fromB32);
    });
    conn.onError(() => conn.destroy());
    conn.onEnd(() => undefined);
  }

  private handleInboundEnvelope(conn: StreamConn, envelope: Envelope, fromB32: string | null): void {
    const peerB32 = fromB32 ?? (envelope.type === 'msg' ? 'unknown' : fromB32);
    switch (envelope.type) {
      case 'msg': {
        // US3: ack with the SAME id goes back in-band, immediately.
        const ack = makeEnvelope('ack', '', envelope.id, envelope.ts);
        try {
          conn.write(encodeEnvelope(ack));
        } catch (err) {
          this.log('warn', `ack write failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        this.emit({
          kind: 'message',
          from: peerB32 ?? 'unknown',
          envelope
        });
        break;
      }
      case 'ack':
        this.emit({ kind: 'ack', msgId: envelope.id, from: peerB32 ?? undefined });
        break;
      case 'ping': {
        const pong = makeEnvelope('pong', '', envelope.id, envelope.ts);
        try {
          conn.write(encodeEnvelope(pong));
        } catch {
          /* best effort */
        }
        break;
      }
      case 'pong':
      case 'hello':
        break;
    }
  }

  // ---------------------------------------------------------------- sending

  /**
   * Dials the contact's stream WITHOUT sending a message (FR-003: exactly one
   * live connection per contact, ContactStreamCache dedups concurrent dials).
   * Resolves when the STREAM CONNECT succeeded; throws otherwise. Inbound
   * envelopes on the new stream (ack/ping/msg) are handled as usual.
   */
  async connectPeer(peer: string): Promise<void> {
    const peerB32 = await normalizePeerAddress(peer);
    const conn = await this.connFor(peerB32);
    this.attachInboundStream(conn, peerB32);
  }

  /**
   * Queues an outbound message (crash-safe first) and attempts one immediate
   * drain. Returns the msg.id for ack correlation. NO retry loop here — drains
   * are triggered by: enqueue, session-recovery and explicit calls only.
   */
  async send(peer: string, body: string): Promise<string> {
    const peerB32 = await normalizePeerAddress(peer);
    const envelope = makeEnvelope('msg', body);
    await this.outbox.enqueue({ msgId: envelope.id, peerB32, body });
    void this.drainOutbox();
    return envelope.id;
  }

  /** Enqueues a pre-built envelope (e.g. group fan-out). */
  async sendEnvelope(peer: string, envelope: Envelope): Promise<string> {
    if (envelope.type !== 'msg') throw new Error('sendEnvelope only accepts msg envelopes');
    const peerB32 = await normalizePeerAddress(peer);
    await this.outbox.enqueue({ msgId: envelope.id, peerB32, body: envelope.body });
    void this.drainOutbox();
    return envelope.id;
  }

  /** Delivers all pending items once (outbox replay after recovery, T031). */
  async drainOutbox(): Promise<void> {
    if (this.draining || this.statusValue !== 'ready') return;
    this.draining = true;
    let failed = 0;
    try {
      const result = await this.outbox.drain(async (item: OutboxItem) => {
        await this.deliver(item);
      });
      failed = result.failed.length;
    } finally {
      this.draining = false;
    }
    // Deliveries can legitimately fail while the PEER's session is not yet
    // back (CANT_REACH_PEER / NO_LEASESET — tunnels build 1–10 min). One
    // capped-backoff retry timer — never a storm (samNative lesson).
    if (failed > 0 && this.running && !this.stopRequested && this.statusValue === 'ready') {
      const delay = this.drainBackoff.next();
      if (this.drainRetryTimer !== null) this.timers.clearTimeout(this.drainRetryTimer);
      this.drainRetryTimer = this.timers.setTimeout(() => {
        this.drainRetryTimer = null;
        if (this.running && !this.stopRequested && this.statusValue === 'ready') {
          void this.drainOutbox();
        }
      }, delay);
    } else if (failed === 0) {
      this.drainBackoff.reset();
    }
  }

  private async deliver(item: OutboxItem): Promise<void> {
    const conn = await this.connFor(item.peerB32);
    // Acks/messages can also arrive on the OUTBOUND stream (in-band, ordered) —
    // attach the same framer/auto-ack handling there.
    this.attachInboundStream(conn, item.peerB32);
    const envelope = makeEnvelope('msg', item.body, item.msgId);
    try {
      conn.write(encodeEnvelope(envelope));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Dead connection → evict so the next drain dials fresh (lazy reconnect,
      // research.md reconnect layer 3).
      this.streams?.evict(item.peerB32);
      this.emit({ kind: 'send-failed', msgId: item.msgId, peerB32: item.peerB32, error: message });
      throw err;
    }
    this.emit({ kind: 'sent', msgId: item.msgId, peerB32: item.peerB32 });
  }

  private async connFor(peerB32: string): Promise<StreamConn> {
    if (!this.streams) {
      // Not established yet (send before ready) — dial lazily.
      this.streams = new ContactStreamCache({
        dial: (destB64) => this.transport.streamConnect({ destB64, timeoutMs: CONNECT_TIMEOUT_MS }),
        lookup: this.lookup
      });
    }
    return this.streams.get(peerB32);
  }
}

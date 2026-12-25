/**
 * Line transport (part of T020/T024): lifts a raw socket factory (node `net`,
 * WebSocket sam-proxy bridge, in-memory test sockets) into the full
 * {@link SamTransport} — using the ONE shared wire implementation
 * (ControlChannel, hello, session, stream dances).
 */

import type {
  CreateSessionOptions,
  DestGenerateOptions,
  DuplexSocket,
  HelloReply,
  HelloRequestOptions,
  NamingReply,
  RawSocketFactory,
  SamTransport,
  SessionStatus,
  StreamAcceptOptions,
  StreamConnectOptions,
  StreamConn,
  Unsubscribe
} from '../adapters/contract.js';
import { acceptOverSocket, connectOverSocket, makeRawConn } from '../sam/stream.js';
import { LineParser } from '../sam/parser.js';
import {
  ControlChannel,
  destGenerate,
  namingLookup,
  performHello,
  sessionCreate,
  destB64ToB32
} from '../sam/session.js';
import { RouterOfflineError, SamProtocolError } from '../sam/types.js';

export interface LineTransportOptions {
  socketFactory: RawSocketFactory;
  /** Per-SAM-request timeout (control plane). */
  requestTimeoutMs?: number;
  /** Per-stream connect/accept timeout. */
  dialTimeoutMs?: number;
}

interface ControlState {
  socket: DuplexSocket;
  control: ControlChannel;
  offClosed: Unsubscribe;
}

export function createLineTransport(opts: LineTransportOptions): SamTransport {
  const requestTimeoutMs = opts.requestTimeoutMs ?? 30_000;
  const dialTimeoutMs = opts.dialTimeoutMs ?? 30_000;

  let controlState: ControlState | null = null;
  let controlBroken = false;
  let sessionDestB64: string | null = null;
  let sessionId: string | null = null;
  const brokenListeners: Array<(err?: Error) => void> = [];
  let closed = false;

  const markBroken = (err?: Error) => {
    controlBroken = true;
    controlState = null;
    for (const l of [...brokenListeners]) l(err);
  };

  const ensureControl = async (): Promise<ControlChannel> => {
    if (closed) throw new SamProtocolError('transport is closed');
    if (controlState && !controlBroken) return controlState.control;
    // Fresh control plane: socket + HELLO handshake.
    const socket = await opts.socketFactory.openSocket({ timeoutMs: requestTimeoutMs });
    const control = new ControlChannel(socket, { requestTimeoutMs });
    const offClosed = control.onClosed((err) => markBroken(err));
    controlState = { socket, control, offClosed };
    controlBroken = false;
    await performHello(control);
    return control;
  };

  return {
    name: 'line',

    async probe() {
      if (closed) return false;
      try {
        return await opts.socketFactory.probe({ timeoutMs: Math.min(requestTimeoutMs, 5000) });
      } catch {
        return false;
      }
    },

    async hello(requestOpts: HelloRequestOptions = {}): Promise<HelloReply> {
      const control = await ensureControl();
      return performHello(control, requestOpts);
    },

    async destGenerate(genOpts: DestGenerateOptions = {}) {
      const control = await ensureControl();
      return destGenerate(control, genOpts);
    },

    async createSession(createOpts: CreateSessionOptions): Promise<SessionStatus> {
      const control = await ensureControl();
      const status = await sessionCreate(control, createOpts);
      sessionId = status.id;
      sessionDestB64 = status.destB64;
      return status;
    },

    async namingLookup(name: string): Promise<NamingReply> {
      const control = await ensureControl();
      return namingLookup(control, name);
    },

    async streamConnect(connectOpts: StreamConnectOptions): Promise<StreamConn> {
      const socket = await opts.socketFactory.openSocket({ timeoutMs: connectOpts.timeoutMs ?? dialTimeoutMs });
      return connectOverSocket(socket, sessionId ?? 'securechat', connectOpts.destB64, connectOpts.timeoutMs ?? dialTimeoutMs);
    },

    async streamAccept(acceptOpts: StreamAcceptOptions = {}): Promise<StreamConn> {
      const socket = await opts.socketFactory.openSocket({ timeoutMs: acceptOpts.timeoutMs ?? dialTimeoutMs });
      return acceptOverSocket(socket, sessionId ?? 'securechat', acceptOpts.timeoutMs ?? dialTimeoutMs);
    },

    /**
     * i2pd LeaseSet workaround, verallgemeinert aus dem Android-Pfad:
     * i2pd published die LeaseSet lazy beim ersten CONNECT — ein Loopback-CONNECT
     * zur eigenen Destination erzwingt genau das (kurzlebig, wird sofort
     * geschlossen). Best effort: Fehler werden geschluckt (Spec Edge Case).
     */
    async publishLeaseSet(): Promise<boolean> {
      if (!sessionDestB64) return false;
      try {
        const conn = await this.streamConnect({ destB64: sessionDestB64, timeoutMs: 8000 });
        conn.end();
        return true;
      } catch {
        return false;
      }
    },

    onBroken(listener: (err?: Error) => void): Unsubscribe {
      brokenListeners.push(listener);
      return () => {
        const idx = brokenListeners.indexOf(listener);
        if (idx >= 0) brokenListeners.splice(idx, 1);
      };
    },

    async close(): Promise<void> {
      closed = true;
      const state = controlState;
      controlState = null;
      if (state) {
        state.offClosed();
        state.control.destroy();
      }
      for (const l of [...brokenListeners]) l(undefined);
    }
  };
}

/** Re-export for adapters that need to switch sockets into raw mode after a first line. */
export { LineParser, makeRawConn, destB64ToB32, RouterOfflineError };

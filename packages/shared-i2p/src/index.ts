/**
 * @secuchat/shared-i2p — public surface.
 *
 * Platform-neutral core: SAM v3.1 wire protocol, NDJSON framing, session
 * lifecycle with capped backoff, idempotent outbox, msg/ack loop.
 * Platform adapters are subpath exports so web bundles never pull Node's
 * `node:net`:
 *   - `@secuchat/shared-i2p/adapters/node`      (Electron/CI)
 *   - `@secuchat/shared-i2p/adapters/capacitor` (Android)
 *   - `@secuchat/shared-i2p/adapters/ws`        (Web/PWA via sam-proxy)
 */

// Contract + types
export type {
  AvailabilityProbe,
  Bytes,
  CreateSessionOptions,
  DestGenerateOptions,
  DestReply,
  DuplexSocket,
  HelloReply,
  HelloRequestOptions,
  NamingReply,
  OpenSocketOptions,
  RawSocketFactory,
  SamKv,
  SamResultCode,
  SamTransport,
  SessionStatus,
  StreamAcceptOptions,
  StreamConn,
  StreamConnectOptions,
  TransportName,
  Unsubscribe
} from './adapters/contract.js';

export {
  LineTooLongError,
  LineParser,
  encodeLine
} from './sam/parser.js';

export {
  SAM_MAX_VERSION,
  SAM_MIN_VERSION,
  buildHelloLine,
  parseHelloReply
} from './sam/hello.js';

export {
  ControlChannel,
  destB64ToB32,
  destGenerate,
  isB32Address,
  namingLookup,
  normalizePeerAddress,
  performHello,
  sessionCreate
} from './sam/session.js';

export {
  ContactStreamCache,
  SamStreamFactory,
  acceptOverSocket,
  connectOverSocket,
  makeRawConn
} from './sam/stream.js';

export {
  RouterOfflineError,
  SamError,
  SamProtocolError,
  SamTimeoutError,
  SamUnsupportedError,
  isRetryableSamResult,
  parseSamLine
} from './sam/types.js';

export {
  ENVELOPE_TYPES,
  EnvelopeError,
  isEnvelope,
  isValidUuid,
  makeEnvelope,
  validateEnvelope
} from './framing/envelope.js';
export type { Envelope, EnvelopeType } from './framing/envelope.js';

export { NdjsonFramer, decodeEnvelope, encodeEnvelope, encodeEnvelopeLine } from './framing/ndjson.js';

export {
  BACKOFF_CAP_MS,
  BACKOFF_STEPS_MS,
  Backoff,
  createSleep,
  realtimeTimers
} from './resilience/backoff.js';
export type { BackoffOptions, SleepFn, TimerHandle, Timers } from './resilience/backoff.js';

export { MemoryOutboxStore, Outbox } from './resilience/outbox.js';
export type { OutboxItem, OutboxOptions, OutboxStore, DrainResult } from './resilience/outbox.js';

export { createLineTransport } from './adapters/line-transport.js';
export type { LineTransportOptions } from './adapters/line-transport.js';

export {
  DEFAULT_SESSION_ID,
  OFFLINE_POLL_MS,
  SamClient
} from './client.js';
export type { SamClientEvent, SamClientOptions, SamClientStatus } from './client.js';

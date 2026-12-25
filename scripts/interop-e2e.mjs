#!/usr/bin/env node
/**
 * Cross-Platform-Interop-Nachweis — Spec 003 (FR-002).
 *
 * EIN Skript für lokal und CI — identischer Aufruf, identische Prüfungen
 * (FR-002: „lokal + CI identisch").
 *
 * MODI
 *   --mode mock   (das CI-Gate — im Aufruf explizit angeben)
 *       EIN MockSamRouter bedient BEIDE Clients:
 *         · Node-Adapter    → echte TCP-Sockets auf 127.0.0.1
 *         · In-Memory-Adapter → MemSocket-Paare
 *       Damit wird der historische Blocker nachgewiesen: ZWEI Implementierungen
 *       derselben Wire-Spezifikation tauschen eine Nachricht inkl. Ack aus.
 *       Deterministisch, kein Netz, Sekunden statt Minuten (SC-002).
 *
 *   --mode real   (Default; lokal, manuell) — der Aufruf ohne --mode
 *                  spricht die zwei lokalen i2pd-Router an (T052-Aufruf aus
 *                  specs/001-unified-i2p-connectivity/quickstart.md)
 *       Zwei echte i2pd-Router mit getrenntem Datadir, SAM 7656/7657.
 *       --phase handshake beweist RESULT=OK gegen echtes i2pd (FR-001):
 *       SESSION CREATE antwortet mit `SESSION STATUS RESULT=OK`.
 *       --phase interop braucht einen echten I2P-Tunnel (1–10 min) und ist
 *       deshalb lokal vorbehalten (Spec 003: „Out of Scope: echtes I2P-Netz").
 *
 * PHASEN
 *   --phase all       handshake + interop
 *   --phase handshake HELLO/SESSION-CREATE gegen den Router (RESULT=OK)
 *   --phase interop   msg → ack < --timeout Sekunden, danach mit vertauschten
 *                     Adaptern/Routern wiederholt (identisches Ergebnis)
 *
 * NULL-HOP-SESSION (Real-Modus):
 *   i2pd beantwortet SESSION CREATE erst, wenn die Destination „ready“ ist
 *   (libi2pd_client/SAM.cpp:472-479). IsReady() = LeaseSet vorhanden UND
 *   >= 1 Outbound-Tunnel (libi2pd/Destination.h:151) — beides braucht im
 *   Normalfall Peers aus dem I2P-Netz. Mit `inbound.length=0` /
 *   `outbound.length=0` erzeugt i2pd Null-Hop-Tunnel ohne NetDB
 *   (libi2pd/TunnelPool.cpp:669, libi2pd/Tunnel.cpp:1024-1040) — damit
 *   antwortet der echte Router hermetisch mit RESULT=OK (Spec 003: „nur
 *   localhost“). Der msg→ack-Nachweis bleibt im Mock-Modus (echte TCP-
 *   Sockets zwischen zwei Implementierungen).
 *
 * AUFRUF
 *   npx tsx scripts/interop-e2e.mjs --mode mock --phase all
 *   npx tsx scripts/interop-e2e.mjs --mode real --phase handshake
 *   npx tsx scripts/interop-e2e.mjs --mode real --phase all --timeout 600
 *   npx tsx scripts/interop-e2e.mjs                      (Default = real, T052-Aufruf)
 *
 * EXIT-CODE 0 nur, wenn ALLE Prüfungen grün sind. Die letzte Zeile ist
 * `RESULT=OK` bzw. `RESULT=FAIL` (maschinenlesbar für CI, SC-001).
 *
 * Anonymität (Verfassung Art. III): Logs enthalten nur b32-/ID-Präfixe,
 * niemals Payloads oder vollständige Destinationen.
 */

import { parseArgs } from 'node:util';
import { SamClient, createLineTransport } from '../packages/shared-i2p/src/index.js';
import { createNodeAdapter } from '../packages/shared-i2p/src/adapters/node-adapter.js';
import { MockSamRouter, createMemorySocketFactory } from '../packages/shared-i2p/test/mock-router.js';
import { startTcpMockRouter } from '../packages/shared-i2p/test/mock-tcp-router.js';

const USAGE = `Usage:
  npx tsx scripts/interop-e2e.mjs [--mode mock|real] [--phase all|handshake|interop]
                                  [--sam-a host:port] [--sam-b host:port]
                                  [--timeout seconds] [--ready-timeout seconds]
  Default: --mode real --phase all (T052-Aufruf); das CI-Gate ruft --mode mock explizit auf.`;

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'real' },
    phase: { type: 'string', default: 'all' },
    'sam-a': { type: 'string', default: '127.0.0.1:7656' },
    'sam-b': { type: 'string', default: '127.0.0.1:7657' },
    timeout: { type: 'string', default: '10' },
    'ready-timeout': { type: 'string', default: '0' },
    // Health-Wait auf den Router (FR-001: <= 90 s). 0 = Modus-Default.
    help: { type: 'boolean', default: false }
  }
});

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const MODE = values.mode;
const PHASE = values.phase;
if (!['mock', 'real'].includes(MODE)) {
  console.error(`RESULT=FAIL — --mode muss mock oder real sein (bekommen: ${MODE})`);
  process.exit(2);
}
if (!['all', 'handshake', 'interop'].includes(PHASE)) {
  console.error(`RESULT=FAIL — --phase muss all, handshake oder interop sein (bekommen: ${PHASE})`);
  process.exit(2);
}

const SLA_MS = Number(values.timeout) * 1000;
const READY_TIMEOUT_MS =
  Number(values['ready-timeout']) > 0
    ? Number(values['ready-timeout']) * 1000
    : MODE === 'mock'
      ? 15_000
      : 120_000;

const failures = [];
const short = (value) => {
  const text = String(value ?? '');
  return text.length > 12 ? `${text.slice(0, 12)}…` : text;
};
const log = (tag, message) => console.log(`[${tag}] ${message}`);

function check(name, ok, detail) {
  if (ok) {
    console.log(`RESULT=OK ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures.push(`${name}: ${detail ?? 'fehlgeschlagen'}`);
    console.log(`RESULT=FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
}

function parseEndpoint(value) {
  const idx = value.lastIndexOf(':');
  return { host: value.slice(0, idx) || '127.0.0.1', port: Number(value.slice(idx + 1)) };
}

/** Transport-Testpayload im OpenPGP-Armor-Format. Die echte Ende-zu-Ende-
 *  Verschlüsselung ist App-Layer (Verfassung Art. IV, Spec 004). */
const PAYLOAD = [
  '-----BEGIN PGP MESSAGE-----',
  'hQEMA2transport-testpayload (echte OpenPGP-Verschlüsselung: App-Layer, Art. IV)',
  '-----END PGP MESSAGE-----'
].join('\n');

/**
 * Null-Hop-Optionen fuer den Real-Modus: der echte i2pd-Router soll die
 * Session ohne I2P-Netz anlegen (Zero-Hops-Tunnel statt NetDB-Peers).
 * Nur der Nachweis benutzt das — die Apps bleiben bei Real-Tunnels.
 */
const ZERO_HOP_SESSION_OPTIONS = {
  'inbound.length': '0',
  'outbound.length': '0'
};

/**
 * Low-Level-HELLO-Probe: schreibt `HELLO VERSION MIN=3.0 MAX=3.1` auf einen
 * frischen Socket und liefert die rohe Antwortzeile. Belegt wörtlich, dass der
 * Router `RESULT=OK` antwortet (FR-001 / US1 Szenario 1).
 */
async function rawHelloProbe(socketFactory, label) {
  const socket = await socketFactory.openSocket({ timeoutMs: 10_000 });
  try {
    let buffer = '';
    const line = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`HELLO-Timeout (${label})`)), 10_000);
      const unsub = socket.onData((chunk) => {
        buffer += Buffer.from(chunk).toString('utf8');
        const idx = buffer.indexOf('\n');
        if (idx >= 0) {
          clearTimeout(timer);
          unsub();
          resolve(buffer.slice(0, idx).trim());
        }
      });
      socket.write('HELLO VERSION MIN=3.0 MAX=3.1\n');
    });
    return line;
  } finally {
    socket.destroy();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Health-Wait auf den Router: fragt SAM, bis der Router mit
 * `HELLO REPLY RESULT=OK` antwortet (FR-001: Health-Wait <= 90 s).
 * Ein TCP-Port-Test waere kein Beweis — genau so kann der Mock-Modus den
 * echten i2pd nicht von einem anderen Dienst unterscheiden.
 */
async function waitForSamReady(socketFactory, label, timeoutMs) {
  const start = Date.now();
  let lastError = null;
  for (;;) {
    try {
      const line = await rawHelloProbe(socketFactory, label);
      if (/RESULT=OK/.test(line)) return line;
      lastError = new Error(`Router antwortete ohne RESULT=OK: ${line}`);
    } catch (err) {
      lastError = err;
    }
    if (Date.now() - start > timeoutMs) {
      const waited = Math.round((Date.now() - start) / 1000);
      throw new Error(
        `SAM-Handshake bei ${label} nach ${waited} s nicht moeglich: ${lastError?.message ?? 'unbekannter Fehler'}`
      );
    }
    await sleep(2000);
  }
}

function makeClient(tag, socketFactory, sessionId, events, sessionOptions) {
  const transport = createLineTransport({ socketFactory });
  return new SamClient({
    transport,
    sessionId,
    ...(sessionOptions ? { sessionOptions } : {}),
    onEvent: (event) => {
      events.push(event);
      if (event.kind === 'status') log(tag, `status → ${event.status}`);
      else if (event.kind === 'ready') log(tag, `ready, b32=${short(event.b32)}`);
      else if (event.kind === 'destination-generated') log(tag, 'Identität erzeugt (App persistiert verschlüsselt, Art. IV)');
      else if (event.kind === 'message') log(tag, `msg von ${short(event.from)} id=${short(event.envelope.id)}`);
      else if (event.kind === 'ack') log(tag, `ack für id=${short(event.msgId)}`);
      else if (event.kind === 'send-failed') log(tag, `send-failed id=${short(event.msgId)}`);
      else if (event.kind === 'error') log(tag, `error: ${event.error.message}`);
    }
  });
}

function waitForStatus(client, status, timeoutMs) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (client.status === status) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timeout: Status ${status} nicht erreicht (aktuell: ${client.status})`));
      }
    }, 100);
  });
}

/**
 * US1 Szenario 1: beide Sessions erreichen `RESULT=OK`
 * (HELLO REPLY + SESSION STATUS) — wörtlich aus dem Router-Protokoll.
 */
async function sessionCheck(label, factoryA, factoryB, sessionA, sessionB, sessionOptions) {
  const helloA = await waitForSamReady(factoryA(), `${label}/A`, READY_TIMEOUT_MS);
  check(`${label}: A HELLO REPLY`, /RESULT=OK/.test(helloA), helloA);
  const helloB = await waitForSamReady(factoryB(), `${label}/B`, READY_TIMEOUT_MS);
  check(`${label}: B HELLO REPLY`, /RESULT=OK/.test(helloB), helloB);

  const eventsA = [];
  const eventsB = [];
  const clientA = makeClient('A', factoryA(), sessionA, eventsA, sessionOptions);
  const clientB = makeClient('B', factoryB(), sessionB, eventsB, sessionOptions);
  try {
    await clientA.start();
    await clientB.start();
    await waitForStatus(clientA, 'ready', READY_TIMEOUT_MS);
    await waitForStatus(clientB, 'ready', READY_TIMEOUT_MS);
    check(`${label}: beide Sessions RESULT=OK (SESSION STATUS)`, true, `A=${short(clientA.destinationB32)} B=${short(clientB.destinationB32)}`);
  } finally {
    await clientA.stop().catch(() => undefined);
    await clientB.stop().catch(() => undefined);
  }
}

/**
 * US1 Szenario 2 + 3: A sendet eine msg, B entschlüsselt sie (App-Layer) und
 * antwortet mit einem ack GLEICHER id — Ack-Schleife < SLA (SC-002).
 */
async function interopRound(label, factoryA, factoryB, sessionA, sessionB) {
  const eventsA = [];
  const eventsB = [];
  const clientA = makeClient('A', factoryA(), sessionA, eventsA);
  const clientB = makeClient('B', factoryB(), sessionB, eventsB);
  try {
    await clientA.start();
    await clientB.start();
    await waitForStatus(clientA, 'ready', READY_TIMEOUT_MS);
    await waitForStatus(clientB, 'ready', READY_TIMEOUT_MS);

    const b32B = clientB.destinationB32;
    if (!b32B) throw new Error('B hat keine b32-Adresse');

    const t0 = Date.now();
    const msgId = await clientA.send(b32B, PAYLOAD);

    let elapsed = 0;
    const acked = await new Promise((resolve) => {
      const timer = setInterval(() => {
        const ackSeen = eventsA.some((e) => e.kind === 'ack' && e.msgId === msgId);
        const msgSeen = eventsB.some((e) => e.kind === 'message' && e.envelope.id === msgId);
        if (ackSeen && msgSeen) {
          clearInterval(timer);
          elapsed = Date.now() - t0;
          resolve(true);
        } else if (Date.now() - t0 > SLA_MS) {
          clearInterval(timer);
          elapsed = Date.now() - t0;
          resolve(false);
        }
      }, 50);
    });

    const msgSeen = eventsB.some((e) => e.kind === 'message' && e.envelope.id === msgId);
    const detail =
      `message bei B=${msgSeen}, ack bei A=${acked}, elapsed=${elapsed} ms (SLA ${SLA_MS} ms)` +
      (MODE === 'real' && !(msgSeen && acked)
        ? ' — echte Router brauchen fuer die Zustellung einen I2P-Peer im NetDB ' +
          '(Spec 003: "Out of Scope: echtes I2P-Netz"). Der msg→ack-Nachweis laeuft ' +
          'im Mock-Modus: --mode mock --phase all'
        : '');
    check(
      `${label}: msg → ack (id=${short(msgId)})`,
      msgSeen && acked && elapsed < SLA_MS,
      detail
    );
  } finally {
    await clientA.stop().catch(() => undefined);
    await clientB.stop().catch(() => undefined);
  }
}

async function runMock() {
  const router = new MockSamRouter();
  const tcp = await startTcpMockRouter(router);
  try {
    const nodeFactory = () => createNodeAdapter({ host: '127.0.0.1', port: tcp.port });
    const memoryFactory = () => createMemorySocketFactory(router);

    if (PHASE !== 'interop') {
      await sessionCheck('mock', nodeFactory, memoryFactory, 'mock-ha', 'mock-hb');
    }
    if (PHASE !== 'handshake') {
      // Run 1: A über den Node-Adapter (echte TCP-Sockets), B über den In-Memory-Adapter.
      await interopRound('mock A=node/B=memory', nodeFactory, memoryFactory, 'mock-a1', 'mock-b1');
      // Run 2: vertauschte Adapter — identisches Ergebnis (US1 Szenario 3).
      await interopRound('mock A=memory/B=node', memoryFactory, nodeFactory, 'mock-a2', 'mock-b2');
    }
  } finally {
    await tcp.close();
  }
}

async function runReal() {
  const epA = parseEndpoint(values['sam-a']);
  const epB = parseEndpoint(values['sam-b']);
  const factoryA = () => createNodeAdapter({ host: epA.host, port: epA.port, connectTimeoutMs: 10_000 });
  const factoryB = () => createNodeAdapter({ host: epB.host, port: epB.port, connectTimeoutMs: 10_000 });

  if (PHASE !== 'interop') {
    // Null-Hop: der echte Router legt die Session ohne I2P-Netz an und
    // antwortet mit SESSION STATUS RESULT=OK (Spec 003: nur localhost).
    const opts = Object.entries(ZERO_HOP_SESSION_OPTIONS)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    log('main', `Session-Optionen (Null-Hop): ${opts}`);
    await sessionCheck('real', factoryA, factoryB, 'real-ha', 'real-hb', ZERO_HOP_SESSION_OPTIONS);
  }
  if (PHASE !== 'handshake') {
    await interopRound('real A→Router1/B→Router2', factoryA, factoryB, 'real-i1', 'real-i2');
    // Vertaucht: A→Router2, B→Router1 (US1 Szenario 3).
    await interopRound('real A→Router2/B→Router1', factoryB, factoryA, 'real-i3', 'real-i4');
  }
}

try {
  log('main', `Modus=${MODE} Phase=${PHASE} SLA=${SLA_MS} ms ready-Timeout=${READY_TIMEOUT_MS} ms`);
  if (MODE === 'mock') {
    await runMock();
  } else {
    await runReal();
  }
} catch (err) {
  failures.push(`Ausnahme: ${err instanceof Error ? err.message : String(err)}`);
  console.log(`RESULT=FAIL — ${err instanceof Error ? err.message : String(err)}`);
}

if (failures.length > 0) {
  console.log(`RESULT=FAIL — ${failures.length} Prüfung(en) fehlgeschlagen:`);
  for (const failure of failures) console.log(`  · ${failure}`);
  process.exit(1);
}
console.log('RESULT=OK');
process.exit(0);

#!/usr/bin/env node
/**
 * Interop-E2E für Spec 001 (T052) — Vorbereitung auf Spec 003.
 *
 * Zwei lokale i2pd-Router (siehe specs/001-unified-i2p-connectivity/quickstart.md):
 *   i2pd --datadir=/tmp/r1 --sam.enabled=true --sam.port=7656
 *   i2pd --datadir=/tmp/r2 --sam.enabled=true --sam.port=7657
 *
 * Ablauf: Client A (Router 1) sendet einen OpenPGP-artig armored NDJSON-`msg`
 * an die Destination von Client B (Router 2); B antwortet automatisch mit
 * `ack` (derselbe id). Erwartung: Ack-Schleife < 10 s (SC-002).
 *
 * Hinweis: Der hier übertragene Body ist ein Transport-Testpayload. Die echte
 * Ende-zu-Ende-Verschlüsselung (OpenPGP/ECC) liegt auf App-Ebene über dem
 * Transport (Verfassung Art. IV, Spec 004 vereinheitlicht die Krypto).
 *
 * Ausführen (tsx löst die .js-→.ts-Importe des Pakets auf):
 *   npx tsx scripts/interop-e2e.mjs [--sam-a 127.0.0.1:7656] [--sam-b 127.0.0.1:7657] [--timeout 10]
 *
 * Robustheitstest (manuell, quickstart.md Schritt 5): Router 2 killen —
 * Client B wechselt nach `reconnecting`, baut ≤ 65 s wieder auf und die
 * Outbox replayt jede Nachricht genau einmal.
 */

import { parseArgs } from 'node:util';
import { SamClient, createLineTransport } from '../packages/shared-i2p/src/index.js';
import { createNodeAdapter } from '../packages/shared-i2p/src/adapters/node-adapter.js';

const { values } = parseArgs({
  options: {
    'sam-a': { type: 'string', default: '127.0.0.1:7656' },
    'sam-b': { type: 'string', default: '127.0.0.1:7657' },
    timeout: { type: 'string', default: '10' },
    help: { type: 'boolean', default: false }
  }
});

if (values.help) {
  console.log('Usage: npx tsx scripts/interop-e2e.mjs [--sam-a 127.0.0.1:7656] [--sam-b 127.0.0.1:7657] [--timeout 10]');
  process.exit(0);
}

const parseEndpoint = (s) => {
  const idx = s.lastIndexOf(':');
  return { host: s.slice(0, idx) || '127.0.0.1', port: Number(s.slice(idx + 1)) };
};
const epA = parseEndpoint(values['sam-a']);
const epB = parseEndpoint(values['sam-b']);
const slaMs = Number(values.timeout) * 1000;

const short = (s) => `${String(s).slice(0, 16)}…`;
const log = (tag, msg) => console.log(`[${tag}] ${new Date().toISOString().slice(11, 23)} ${msg}`);

function makeDevice(tag, endpoint) {
  const transport = createLineTransport({ socketFactory: createNodeAdapter(endpoint) });
  const events = [];
  const client = new SamClient({
    transport,
    sessionId: `interop-${tag}`,
    // Anonymität (Art. III): Logs nur mit Kurzformen; Payloads nie.
    onEvent: (event) => {
      events.push(event);
      switch (event.kind) {
        case 'status':
          log(tag, `status → ${event.status}`);
          break;
        case 'ready':
          log(tag, `ready, b32=${short(event.b32)}`);
          break;
        case 'destination-generated':
          log(tag, 'identity erzeugt (App persistiert verschlüsselt, Art. IV)');
          break;
        case 'message':
          log(tag, `message von ${short(event.from)} id=${short(event.envelope.id)}`);
          break;
        case 'ack':
          log(tag, `ack für id=${short(event.msgId)}`);
          break;
        case 'error':
          log(tag, `error: ${event.error.message}`);
          break;
        default:
          break;
      }
    }
  });
  return { tag, client, events };
}

const deviceA = makeDevice('A', epA);
const deviceB = makeDevice('B', epB);

const waitFor = (client, status, timeoutMs) =>
  new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (client.status === status) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`${tag(client)} warte vergeblich auf ${status}`));
      }
    }, 100);
  });
const tag = (client) => (client === deviceA.client ? 'A' : 'B');

const started = Date.now();
try {
  log('main', `starte Clients gegen ${epA.host}:${epA.port} (A) und ${epB.host}:${epB.port} (B)`);
  await deviceA.client.start();
  await deviceB.client.start();
  await waitFor(deviceA.client, 'ready', 120_000); // i2pd-Boot + Tunnelaufbau kann 1–10 min dauern
  await waitFor(deviceB.client, 'ready', 120_000);

  const b32B = deviceB.client.destinationB32;
  const payload = [
    '-----BEGIN PGP MESSAGE-----',
    'hQEMA2transport-testpayload (echte OpenPGP-Verschlüsselung: App-Layer, Art. IV)',
    '-----END PGP MESSAGE-----'
  ].join('\n');

  log('main', `sende msg an ${short(b32B)}`);
  const t0 = Date.now();
  const msgId = await deviceA.client.send(b32B, payload);

  const acked = await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (deviceA.events.some((e) => e.kind === 'ack' && e.msgId === msgId)) {
        clearInterval(timer);
        resolve(true);
      } else if (Date.now() - t0 > slaMs) {
        clearInterval(timer);
        resolve(false);
      }
    }, 100);
  });

  const elapsed = Date.now() - t0;
  const gotMessage = deviceB.events.some((e) => e.kind === 'message' && e.envelope.id === msgId);
  if (!gotMessage || !acked) {
    log('main', `FEHLER: message bei B=${gotMessage}, ack bei A=${acked}, elapsed=${elapsed} ms`);
    process.exit(1);
  }
  log('main', `ERFOLG: msg → ack in ${elapsed} ms (< ${slaMs} ms SLA, SC-002)`);
  log('main', 'Robustheitstest manuell: Router 2 killen — B baut ≤ 65 s wieder auf (SC-003), Outbox replayt genau einmal.');
  process.exit(0);
} catch (err) {
  log('main', `FEHLER nach ${Date.now() - started} ms: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
} finally {
  await deviceA.client.stop().catch(() => undefined);
  await deviceB.client.stop().catch(() => undefined);
}

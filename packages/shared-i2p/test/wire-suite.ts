/**
 * Wire-Suite (SC-001): DER gemeinsame Testkatalog für SAM v3.1 + Chat-Framing.
 * Er läuft unverändert gegen JEDEN Transport (In-Memory, Node-TCP,
 * Capacitor-Mock, WebSocket-Bridge) — identische Tests, identische Assertions
 * (Spec 001, User Story 1, Independent Test: "identische Ergebnisse").
 */

import { describe, expect, it } from 'vitest';
import { SamClient } from '../src/client.js';
import { NdjsonFramer, encodeEnvelope } from '../src/framing/ndjson.js';
import { makeEnvelope } from '../src/framing/envelope.js';
import { SamError } from '../src/sam/types.js';
import type { SamTransport, StreamConn } from '../src/adapters/contract.js';
import { createEventedClient, sleep, waitForCondition, waitForStatus, type EventedClient } from './helpers.js';

export interface FixtureRouter {
  /** Router-Crash (alle Verbindungen sterben). */
  crash(): Promise<void>;
  /** Router-Neustart (frischer Prozess, Sessions weg). */
  restart(): Promise<void>;
  /** Loopback-CONNECTs zur eigenen Destination (LeaseSet-Publish-Trick). */
  publishAttempts(): number;
  lastSignatureType(): string | null;
}

export interface TransportPair {
  a: SamTransport;
  b: SamTransport;
  /** b32 → destB64 über die plattformnativ geeignete Auflösung
   *  (Line-Transports: NAMING LOOKUP; Capacitor: Kontakt-Registry-Injektion). */
  lookup(peer: string): Promise<string>;
  /** Destination (b64) → b32-Adresse (Mock-Registry, verhält sich wie i2pd). */
  b32Of(destB64: string): Promise<string>;
  close(): Promise<void>;
}

export interface WireFixture {
  name: string;
  createPair(): Promise<TransportPair>;
  router: FixtureRouter;
  close(): Promise<void>;
}

let pairSeq = 0;

const SUITE_TIMEOUT = 20_000;

export function defineWireSuite(fixture: WireFixture): void {
  describe(`wire suite: ${fixture.name}`, () => {
    it(
      'US1-1: HELLO VERSION MIN=3.0 MAX=3.1 → HELLO REPLY RESULT=OK VERSION=3.1',
      async () => {
        const pair = await fixture.createPair();
        try {
          const reply = await pair.a.hello({ min: '3.0', max: '3.1' });
          expect(reply.version).toBe('3.1');
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'Edge Case: Versions-Capping — der Client hält 3.1, kein 3.2/3.3',
      async () => {
        const pair = await fixture.createPair();
        try {
          // Selbst bei MAX=3.3 antwortet der Router (i2pd-Verhalten) höchstens 3.1.
          const reply = await pair.a.hello({ min: '3.0', max: '3.3' });
          expect(['3.0', '3.1']).toContain(reply.version);
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'Edge Case: DEST GENERATE SIGNATURE_TYPE=7 (Ed25519)',
      async () => {
        const pair = await fixture.createPair();
        try {
          const dest = await pair.a.destGenerate({ signatureType: '7' });
          expect(dest.pubB64.length).toBeGreaterThan(0);
          expect(dest.privB64.length).toBeGreaterThan(0);
          expect(fixture.router.lastSignatureType()).toBe('7');
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'US1-1: SESSION CREATE STYLE=STREAM → SESSION STATUS RESULT=OK',
      async () => {
        const pair = await fixture.createPair();
        try {
          const dest = await pair.a.destGenerate({ signatureType: '7' });
          const status = await pair.a.createSession({
            id: `p${++pairSeq}-a`,
            destPrivB64: dest.privB64,
            destPubB64: dest.pubB64
          });
          expect(status.destB64).toBe(dest.pubB64);
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'SESSION CREATE mit doppelter ID → SamError',
      async () => {
        const pair = await fixture.createPair();
        try {
          const dest = await pair.a.destGenerate({ signatureType: '7' });
          const id = `p${++pairSeq}-dup`;
          await pair.a.createSession({ id, destPrivB64: dest.privB64, destPubB64: dest.pubB64 });
          const dest2 = await pair.a.destGenerate({ signatureType: '7' });
          await expect(
            pair.a.createSession({ id, destPrivB64: dest2.privB64, destPubB64: dest2.pubB64 })
          ).rejects.toBeInstanceOf(SamError);
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'NAMING LOOKUP / Kontakt-Auflösung: b32 → destB64',
      async () => {
        const pair = await fixture.createPair();
        try {
          const dest = await pair.a.destGenerate({ signatureType: '7' });
          await pair.a.createSession({ id: `p${++pairSeq}-a`, destPrivB64: dest.privB64, destPubB64: dest.pubB64 });
          const b32 = await pair.b32Of(dest.pubB64);
          expect(b32).toMatch(/\.b32\.i2p$/);
          const resolved = await pair.lookup(b32);
          expect(resolved).toBe(dest.pubB64);
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'FR-003: STREAM CONNECT/ACCEPT — Rohbytes in beide Richtungen',
      async () => {
        const pair = await fixture.createPair();
        try {
          const { connA, connB, close } = await openStreamPair(pair);
          const receivedOnA: string[] = [];
          const receivedOnB: string[] = [];
          connA.onData((chunk) => receivedOnA.push(new TextDecoder().decode(chunk)));
          connB.onData((chunk) => receivedOnB.push(new TextDecoder().decode(chunk)));

          connB.write('bytes-to-a');
          connA.write('bytes-to-b');
          await sleep(80);

          expect(receivedOnA.join('')).toBe('bytes-to-a');
          expect(receivedOnB.join('')).toBe('bytes-to-b');
          close();
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'US3-1 / FR-004: NDJSON-Frames über Segmentgrenzen (Split + Merge) ohne Verlust',
      async () => {
        const pair = await fixture.createPair();
        try {
          const { connA, connB, close } = await openStreamPair(pair);
          const framer = new NdjsonFramer();
          const decoded: string[] = [];
          connA.onData((chunk) => {
            for (const envelope of framer.push(chunk)) decoded.push(envelope.body);
          });

          const e1 = makeEnvelope('msg', 'frame-one');
          const e2 = makeEnvelope('msg', 'frame-two');
          const e3 = makeEnvelope('msg', 'frame-three');

          const bytes1 = encodeEnvelope(e1);
          // Split mitten im ersten Frame (TCP-Segmentgrenze):
          connB.write(bytes1.subarray(0, 5));
          await sleep(10);
          connB.write(bytes1.subarray(5));
          await sleep(10);
          // Merge: zwei Frames in einem Segment:
          const merged = new Uint8Array(encodeEnvelope(e2).length + encodeEnvelope(e3).length);
          merged.set(encodeEnvelope(e2), 0);
          merged.set(encodeEnvelope(e3), encodeEnvelope(e2).length);
          connB.write(merged);
          await sleep(80);

          expect(decoded).toEqual(['frame-one', 'frame-two', 'frame-three']);
          close();
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'Edge Case: Framing toleriert \\r\\n-Zeilenenden',
      async () => {
        const pair = await fixture.createPair();
        try {
          const { connA, connB, close } = await openStreamPair(pair);
          const framer = new NdjsonFramer();
          const decoded: string[] = [];
          connA.onData((chunk) => {
            for (const envelope of framer.push(chunk)) decoded.push(envelope.body);
          });
          connB.write(JSON.stringify(makeEnvelope('msg', 'crlf-tolerant')) + '\r\n');
          await sleep(80);
          expect(decoded).toEqual(['crlf-tolerant']);
          close();
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'US3-2: msg → ack mit derselben id in < 10 s (SLA, SC-002)',
      async () => {
        const pair = await fixture.createPair();
        try {
          const deviceA = await startDevice(pair, `p${++pairSeq}-dev-a`, pair.a);
          const deviceB = await startDevice(pair, `p${++pairSeq}-dev-b`, pair.b);
          await waitForStatus(deviceA.client, 'ready');
          await waitForStatus(deviceB.client, 'ready');
          const b32B = deviceB.client.destinationB32;
          expect(b32B).toBeTruthy();

          const started = Date.now();
          const msgId = await deviceA.client.send(b32B as string, '-----BEGIN PGP MESSAGE-----sla-----END PGP MESSAGE-----');
          await waitForCondition(
            () => deviceA.events.some((e) => e.kind === 'ack' && e.msgId === msgId),
            'ack echo on device A'
          );
          const elapsed = Date.now() - started;
          expect(elapsed).toBeLessThan(10_000);

          // B hat die Nachricht empfangen (Auto-Ack-Pfad):
          const messages = deviceB.events.filter((e) => e.kind === 'message');
          expect(messages.length).toBeGreaterThanOrEqual(1);

          await deviceA.client.stop();
          await deviceB.client.stop();
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'Edge Case: publishLeaseSet nach SESSION CREATE (i2pd-Lazy-Publish)',
      async () => {
        const pair = await fixture.createPair();
        try {
          const dest = await pair.a.destGenerate({ signatureType: '7' });
          await pair.a.createSession({ id: `p${++pairSeq}-a`, destPrivB64: dest.privB64, destPubB64: dest.pubB64 });
          expect(typeof pair.a.publishLeaseSet).toBe('function');
          const result = await pair.a.publishLeaseSet?.();
          expect(typeof result).toBe('boolean');
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it(
      'US2-2: probe spiegelt Router-Verfügbarkeit',
      async () => {
        const pair = await fixture.createPair();
        try {
          expect(await pair.a.probe()).toBe(true);
        } finally {
          await pair.close();
        }
      },
      SUITE_TIMEOUT
    );

    it('fixture teardown', async () => {
      await fixture.close();
    });
  });
}

// ------------------------------------------------------------- suite helpers

/** Zwei Sessions + ein gepaarter Stream (Accept auf A, Connect von B). */
async function openStreamPair(pair: TransportPair): Promise<{
  connA: StreamConn;
  connB: StreamConn;
  close: () => void;
}> {
  const destA = await pair.a.destGenerate({ signatureType: '7' });
  const sessionA = await pair.a.createSession({
    id: `p${++pairSeq}-str-a`,
    destPrivB64: destA.privB64,
    destPubB64: destA.pubB64
  });
  const destB = await pair.b.destGenerate({ signatureType: '7' });
  await pair.b.createSession({ id: `p${++pairSeq}-str-b`, destPrivB64: destB.privB64, destPubB64: destB.pubB64 });

  const acceptPromise = pair.a.streamAccept();
  const connB = await pair.b.streamConnect({ destB64: sessionA.destB64 });
  const connA = await acceptPromise;
  return {
    connA,
    connB,
    close: () => {
      connA.end();
      connB.end();
    }
  };
}

/** Startet ein komplettes Gerät (SamClient) auf einem Transport. */
export async function startDevice(
  pair: TransportPair,
  sessionId: string,
  transport: SamTransport,
  lookup?: (peer: string) => Promise<string>,
  identity?: { destPrivB64: string; destPubB64: string }
): Promise<EventedClient> {
  const device = createEventedClient((onEvent) => {
    const client = new SamClient({
      transport,
      sessionId,
      lookup: lookup ?? pair.lookup,
      destPrivB64: identity?.destPrivB64,
      destPubB64: identity?.destPubB64,
      onEvent
    });
    return client;
  });
  await device.client.start();
  return device;
}

/**
 * Spec 003 (US1 Szenario 1) — Session-Optionen muessen unveraendert in der
 * SESSION-CREATE-Zeile landen.
 *
 * Hintergrund (i2pd 2.59.0, Quellbeleg):
 *   · SESSION CREATE wird erst beantwortet, wenn die Destination "ready" ist
 *     (libi2pd_client/SAM.cpp:472-479, Readiness-Timer 3 s).
 *   · IsReady() = LeaseSet vorhanden UND mindestens ein Outbound-Tunnel
 *     (libi2pd/Destination.h:151).
 *   · Beides entsteht ohne I2P-Netz nur mit Null-Hop-Tunneln:
 *     SelectPeers() kehrt bei numHops <= 0 ohne Peer-Auswahl zurueck
 *     (libi2pd/TunnelPool.cpp:669) und Tunnel.cpp:1024-1040 erzeugt dann
 *     Zero-Hops-Tunnel ohne NetDB.
 *
 * Der Interop-Nachweis nutzt `inbound.length=0` / `outbound.length=0`;
 * die Apps bleiben bei Real-Tunnels (Default).
 */

import { describe, expect, it } from 'vitest';
import { SamClient } from '../src/client.js';
import { createLineTransport } from '../src/adapters/line-transport.js';
import { MockSamRouter, createMemorySocketFactory } from './mock-router.js';
import { createEventedClient, waitForStatus } from './helpers.js';

describe('Spec 003: SESSION-CREATE-Optionen', () => {
  it('SamClient reicht sessionOptions unveraendert an SESSION CREATE weiter', async () => {
    const router = new MockSamRouter();
    const transport = createLineTransport({ socketFactory: createMemorySocketFactory(router) });
    const device = createEventedClient((onEvent) =>
      new SamClient({
        transport,
        sessionId: 'opt-zero-hop',
        sessionOptions: { 'inbound.length': '0', 'outbound.length': '0' },
        onEvent
      })
    );

    await device.client.start();
    await waitForStatus(device.client, 'ready');

    expect(router.lastSessionOptions).toMatchObject({
      'inbound.length': '0',
      'outbound.length': '0'
    });
    await device.client.stop();
  });

  it('ohne sessionOptions bleiben nur die Default-Optionen (i2cp.leaseSetEncType)', async () => {
    const router = new MockSamRouter();
    const transport = createLineTransport({ socketFactory: createMemorySocketFactory(router) });
    const device = createEventedClient((onEvent) =>
      new SamClient({
        transport,
        sessionId: 'opt-default',
        onEvent
      })
    );

    await device.client.start();
    await waitForStatus(device.client, 'ready');

    expect(router.lastSessionOptions?.['inbound.length']).toBeUndefined();
    expect(router.lastSessionOptions?.['outbound.length']).toBeUndefined();
    expect(router.lastSessionOptions?.['i2cp.leaseSetEncType']).toBe('6,4');
    await device.client.stop();
  });
});

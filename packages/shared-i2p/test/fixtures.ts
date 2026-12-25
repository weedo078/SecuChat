/**
 * Wire-Suite-Fixtures: derselbe Katalog läuft gegen vier Umgebungen (US1/SC-001):
 *   1. memory     — In-Memory-Sockets + Mock-Router (deterministisch)
 *   2. node       — echter TCP-Loopback über den Node-Adapter (Electron-Pfad)
 *   3. capacitor  — natives-Plugin-Mock über den Capacitor-Adapter (Android-Pfad)
 *   4. ws         — WebSocket-Bridge (sam-proxy-Semantik) über den WS-Adapter
 */

import * as net from 'node:net';
import * as http from 'node:http';
import { WebSocketServer } from 'ws';
import { createLineTransport } from '../src/adapters/line-transport.js';
import { createNodeAdapter } from '../src/adapters/node-adapter.js';
import { createCapacitorAdapter } from '../src/adapters/capacitor-adapter.js';
import { createWsAdapter } from '../src/adapters/ws-adapter.js';
import type { SamTransport } from '../src/adapters/contract.js';
import { MockSamRouter, createMemorySocketFactory, b32FromDestB64 } from './mock-router.js';
import { startTcpMockRouter, type TcpMockRouter } from './mock-tcp-router.js';
import { createMockPluginPair, NativeSamDaemon, type MockPlugin } from './mock-plugin.js';
import type { WireFixture, FixtureRouter, TransportPair } from './wire-suite.js';

// --------------------------------------------------------------- 1. memory

export function memoryFixture(): WireFixture {
  const router = new MockSamRouter();
  return {
    name: 'memory',
    router: routerFixture(router),
    async createPair(): Promise<TransportPair> {
      const socketFactory = createMemorySocketFactory(router);
      const a = createLineTransport({ socketFactory });
      const b = createLineTransport({ socketFactory });
      return {
        a,
        b,
        lookup: async (peer) => (await a.namingLookup(peer)).destB64,
        b32Of: (destB64) => router.computeB32(destB64),
        close: async () => {
          await a.close();
          await b.close();
        }
      };
    },
    async close() {
      /* router is garbage once unreferenced */
    }
  };
}

// ----------------------------------------------------------------- 2. node

export function nodeFixture(): WireFixture {
  let tcp: TcpMockRouter | null = null;
  return {
    name: 'node-tcp',
    router: {
      async crash() {
        if (!tcp) throw new Error('node fixture not started');
        await tcp.router.down();
      },
      async restart() {
        if (!tcp) throw new Error('node fixture not started');
        await tcp.router.up();
      },
      publishAttempts: () => tcp?.router.publishAttempts ?? 0,
      lastSignatureType: () => tcp?.router.lastSignatureType ?? null
    },
    async createPair(): Promise<TransportPair> {
      if (!tcp) tcp = await startTcpMockRouter();
      const router = tcp.router;
      const adapterA = createNodeAdapter({ port: tcp.port });
      const adapterB = createNodeAdapter({ port: tcp.port });
      const a = createLineTransport({ socketFactory: adapterA });
      const b = createLineTransport({ socketFactory: adapterB });
      return {
        a,
        b,
        lookup: async (peer) => (await b.namingLookup(peer)).destB64,
        b32Of: (destB64) => router.computeB32(destB64),
        close: async () => {
          await a.close();
          await b.close();
        }
      };
    },
    async close() {
      await tcp?.close();
      tcp = null;
    }
  };
}

function routerFixture(router: MockSamRouter): FixtureRouter {
  return {
    crash: () => router.down(),
    restart: () => router.up(),
    publishAttempts: () => router.publishAttempts,
    lastSignatureType: () => router.lastSignatureType
  };
}

// ------------------------------------------------------------ 3. capacitor

export function capacitorFixture(): WireFixture {
  const { a: pluginA, b: pluginB, daemon } = createMockPluginPair();
  return {
    name: 'capacitor-mock',
    router: {
      crash: async () => daemon.setDown(true),
      restart: async () => daemon.setDown(false),
      publishAttempts: () => daemon.leaseSetPublishes,
      lastSignatureType: () => daemon.lastSignatureType
    },
    async createPair(): Promise<TransportPair> {
      const a = createCapacitorAdapter({ plugin: pluginA });
      const b = createCapacitorAdapter({ plugin: pluginB });
      const registryLookup = async (peer: string): Promise<string> => {
        const session = [...daemon.sessions.values()].find((s) => s.b32 === peer);
        if (!session) throw new Error(`mock daemon: no destination for ${peer.slice(0, 16)}…`);
        return session.pubB64;
      };
      return {
        a,
        b,
        lookup: registryLookup,
        b32Of: (destB64) => b32FromDestB64(destB64),
        close: async () => {
          await a.close();
          await b.close();
        }
      };
    },
    async close() {
      /* daemon lifetime ends with the fixture */
    }
  };
}

// ------------------------------------------------------------------- 4. ws

export function wsFixture(): WireFixture {
  let tcp: TcpMockRouter | null = null;
  let bridge: { url: string; close(): Promise<void> } | null = null;
  return {
    name: 'ws-bridge',
    router: {
      async crash() {
        if (!tcp) throw new Error('ws fixture not started');
        await tcp.router.down();
      },
      async restart() {
        if (!tcp) throw new Error('ws fixture not started');
        await tcp.router.up();
      },
      publishAttempts: () => tcp?.router.publishAttempts ?? 0,
      lastSignatureType: () => tcp?.router.lastSignatureType ?? null
    },
    async createPair(): Promise<TransportPair> {
      if (!tcp) tcp = await startTcpMockRouter();
      if (!bridge) bridge = await startWsBridge(tcp.port);
      const router = tcp.router;
      const a = createLineTransport({ socketFactory: createWsAdapter({ url: bridge.url }) });
      const b = createLineTransport({ socketFactory: createWsAdapter({ url: bridge.url }) });
      return {
        a,
        b,
        lookup: async (peer) => (await a.namingLookup(peer)).destB64,
        b32Of: (destB64) => router.computeB32(destB64),
        close: async () => {
          await a.close();
          await b.close();
        }
      };
    },
    async close() {
      await bridge?.close();
      await tcp?.close();
      bridge = null;
      tcp = null;
    }
  };
}

/**
 * Miniaturausgabe des sam-proxy: pro WS-Verbindung eine rohe TCP-Verbindung
 * zum SAM-Port, Frames = Byte-Strom (Text oder Binary).
 */
export function startWsBridge(targetPort: number): Promise<{ url: string; close(): Promise<void> }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(426, { Connection: 'close' });
    res.end('Upgrade Required');
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => {
    const upstream = net.connect({ host: '127.0.0.1', port: targetPort });
    upstream.setNoDelay(true);
    upstream.on('data', (buf) => {
      if (ws.readyState === ws.OPEN) ws.send(buf);
    });
    ws.on('message', (data) => {
      upstream.write(data as Buffer);
    });
    const teardown = () => {
      try {
        upstream.destroy();
      } catch {
        /* ignore */
      }
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };
    ws.on('close', teardown);
    ws.on('error', teardown);
    upstream.on('close', teardown);
    upstream.on('error', teardown);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({
        url: `ws://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((res) => {
            wss.close(() => {
              server.close(() => res());
            });
            for (const client of wss.clients) client.terminate();
          })
      });
    });
  });
}

export type { SamTransport };

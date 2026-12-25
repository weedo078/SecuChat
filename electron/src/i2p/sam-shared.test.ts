/**
 * Regressionstest fuer den SAM-Handshake im Electron-Main-Prozess.
 *
 * Regression (Spec 007 / FR-014): `createNodeAdapter` wurde zur Laufzeit aus
 * shared-i2p/index.js gelesen. Der Index exportiert den Node-Adapter aber
 * bewusst NICHT (er bleibt plattformneutral, damit kein node:net in den
 * Web-Bundle wandert). Der TypeScript-Typ taeuschte, weil das Modul per
 * `as unknown as` gecastet wurde — zur Laufzeit war der Wert undefined:
 * 'TypeError: createNodeAdapter is not a function'. Der SAM-Handshake lief
 * nie an, die App meldete dauerhaft 'kein Router', obwohl der Router lauschte.
 *
 * Der Test faengt genau das ab: der Adapter muss aus dem Subpath-Export
 * kommen und der Handshake muss ueber echtes TCP laufen.
 *
 * Bewusst ohne Import aus packages/shared-i2p/test — ein Test im
 * Electron-Paket darf keine Dateien ausserhalb seines rootDir importieren
 * (TS6059). Der minimale SAM-Server steht deshalb unten.
 */
import { describe, it, expect, vi } from 'vitest';
import { createServer, type Server, type Socket } from 'node:net';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => tmpdir(),
  },
}));

import { sharedNodeAdapterEntry } from './sam-shared';

interface DistIndex {
  createLineTransport: (opts: { socketFactory: unknown }) => {
    hello(opts?: unknown): Promise<{ version: string; kv: Record<string, string> }>;
    close(): Promise<void>;
  };
}

interface DistNodeAdapter {
  createNodeAdapter: (opts: { host: string; port: number }) => unknown;
}

/** Minimaler SAM-Server: beantwortet den HELLO-Handshake. */
async function startFakeSamServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.on('close', () => sockets.delete(socket));
    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        const upper = line.toUpperCase();
        if (upper.startsWith('HELLO')) {
          socket.write('HELLO REPLY RESULT=OK VERSION=3.1\n');
        } else {
          socket.write('RESULT=OK\n');
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    port: port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of [...sockets]) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/**
 * Der Electron-Prozess laedt shared-i2p zur Laufzeit aus dem DIST-Build
 * (electron-builder: extraResources "shared-i2p"). Fehlt der Build, gibt es
 * hier eine klare Anweisung statt eines unleserlichen Import-Fehlers.
 */
function distEntry(): string {
  const entry = sharedNodeAdapterEntry();
  if (!existsSync(entry)) {
    throw new Error(
      'shared-i2p-Dist fehlt: ' + entry + ' — zuerst bauen: npm --prefix ../packages/shared-i2p run build:dist'
    );
  }
  return entry;
}

describe('shared-i2p im Electron-Main-Prozess', () => {
  it('laedt den Node-Adapter aus dem Subpath-Export', async () => {
    const entry = distEntry();
    expect(entry.endsWith(join('adapters', 'node-adapter.js'))).toBe(true);

    const indexEntry = join(entry, '..', '..', 'index.js');
    const index = (await import(pathToFileURL(indexEntry).href)) as unknown as Record<string, unknown>;
    const nodeMod = (await import(pathToFileURL(entry).href)) as unknown as Record<string, unknown>;

    // Der Index ist plattformneutral und exportiert den Adapter nicht —
    // deshalb MUSS der Electron-Pfad den Subpath nehmen.
    expect(index.createNodeAdapter).toBeUndefined();
    expect(typeof nodeMod.createNodeAdapter).toBe('function');
  });

  it(
    'SAM-Handshake laeuft ueber echtes TCP mit dem Subpath-Adapter',
    async () => {
      const server = await startFakeSamServer();
      const entry = distEntry();
      const indexEntry = join(entry, '..', '..', 'index.js');
      const index = (await import(pathToFileURL(indexEntry).href)) as unknown as DistIndex;
      const nodeMod = (await import(pathToFileURL(entry).href)) as unknown as DistNodeAdapter;

      try {
        const transport = index.createLineTransport({
          socketFactory: nodeMod.createNodeAdapter({ host: '127.0.0.1', port: server.port }),
        });
        const reply = await transport.hello();
        expect(reply.kv['RESULT']).toBe('OK');
        expect(reply.version).toBe('3.1');
        await transport.close();
      } finally {
        await server.close();
      }
    },
    30_000,
  );
});

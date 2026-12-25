/**
 * TCP wrapper for the mock router — drives the Node adapter over REAL
 * localhost sockets (identical wire bytes as against i2pd).
 */

import * as net from 'node:net';
import { wrapNetSocket } from '../src/adapters/node-adapter.js';
import { MockSamRouter } from './mock-router.js';

export interface TcpMockRouter {
  port: number;
  router: MockSamRouter;
  close(): Promise<void>;
}

export function startTcpMockRouter(router: MockSamRouter = new MockSamRouter()): Promise<TcpMockRouter> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    sock.setNoDelay(true);
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    router.handleConn(wrapNetSocket(sock));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({
        port,
        router,
        close: () =>
          new Promise<void>((res) => {
            // Destroy lingering stream sockets (armed accepts, raw streams) —
            // server.close() alone waits on them. (Some Node builds lack
            // closeAllConnections, so we track sockets ourselves.)
            for (const sock of [...sockets]) sock.destroy();
            server.close(() => res());
          })
      });
    });
  });
}

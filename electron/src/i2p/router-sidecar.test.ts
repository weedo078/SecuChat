import { describe, it, expect, afterEach } from 'vitest';
import { createServer } from 'node:net';
import { join } from 'node:path';
import {
  resolveRouterPaths,
  buildRouterArgs,
  isSamReachable,
  startRouter,
  SAM_PORT,
  SAM_HOST,
} from './router-sidecar';

const servers: ReturnType<typeof createServer>[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

describe('resolveRouterPaths', () => {
  it('liefert null auf Nicht-Windows-Systemen', () => {
    const paths = resolveRouterPaths({
      platform: 'linux',
      packaged: true,
      resourcesPath: 'C:/app/resources',
      appPath: 'C:/app',
      userData: 'C:/users/me/AppData/SecuChat',
    });
    expect(paths).toBeNull();
  });

  it('nutzt im Paket resources/i2pd', () => {
    const paths = resolveRouterPaths({
      platform: 'win32',
      packaged: true,
      resourcesPath: 'C:/Program Files/SecuChat/resources',
      appPath: 'C:/Program Files/SecuChat/resources/app.asar',
      userData: 'C:/users/me/AppData/SecuChat',
    });
    expect(paths).not.toBeNull();
    expect(paths!.binary).toBe(join('C:/Program Files/SecuChat/resources', 'i2pd', 'i2pd.exe'));
    expect(paths!.config).toBe(join('C:/Program Files/SecuChat/resources', 'i2pd', 'i2pd.conf'));
    expect(paths!.certsDir).toBe(join('C:/Program Files/SecuChat/resources', 'i2pd', 'certificates'));
  });

  it('legt die Router-Daten unter userData ab, nicht in den Installationsordner', () => {
    const paths = resolveRouterPaths({
      platform: 'win32',
      packaged: true,
      resourcesPath: 'C:/Program Files/SecuChat/resources',
      appPath: 'C:/x',
      userData: 'C:/users/me/AppData/SecuChat',
    });
    expect(paths!.dataDir).toBe(join('C:/users/me/AppData/SecuChat', 'i2pd'));
    expect(paths!.logFile).toBe(join('C:/users/me/AppData/SecuChat', 'i2pd', 'i2pd.log'));
  });

  it('nutzt im Dev-Modus electron/resources/i2pd', () => {
    const paths = resolveRouterPaths({
      platform: 'win32',
      packaged: false,
      resourcesPath: 'C:/ignored',
      appPath: 'C:/repo/electron',
      userData: 'C:/users/me/AppData/SecuChat',
    });
    expect(paths!.binary).toBe(join('C:/repo/electron', 'resources', 'i2pd', 'i2pd.exe'));
  });
});

describe('buildRouterArgs', () => {
  const paths = {
    binary: 'C:/r/i2pd.exe',
    config: 'C:/r/i2pd.conf',
    certsDir: 'C:/r/certificates',
    dataDir: 'C:/d/i2pd',
    logFile: 'C:/d/i2pd/i2pd.log',
  };

  it('aktiviert SAM explizit auf 7656', () => {
    const args = buildRouterArgs(paths);
    expect(args).toContain('--sam.enabled=true');
    expect(args).toContain('--sam.port=' + SAM_PORT);
    expect(args).toContain('--sam.address=' + SAM_HOST);
  });

  it('bindet Config, Zertifikate und Datadir', () => {
    const args = buildRouterArgs(paths);
    expect(args).toContain('--conf=C:/r/i2pd.conf');
    expect(args).toContain('--certsdir=C:/r/certificates');
    expect(args).toContain('--datadir=C:/d/i2pd');
  });

  it('laesst HTTP- und SOCKS-Proxy aus', () => {
    const args = buildRouterArgs(paths);
    expect(args).toContain('--httpproxy.enabled=false');
    expect(args).toContain('--socksproxy.enabled=false');
  });
});

describe('isSamReachable', () => {
  it('erklaert einen offenen Port als erreichbar', async () => {
    const server = createServer((socket) => socket.end());
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    expect(await isSamReachable('127.0.0.1', port)).toBe(true);
  });

  it('erklaert einen geschlossenen Port als nicht erreichbar', async () => {
    const server = createServer((socket) => socket.end());
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    servers.pop();
    expect(await isSamReachable('127.0.0.1', port, 500)).toBe(false);
  });
});

describe('startRouter', () => {
  it('meldet ein fehlendes Router-Binary, ohne zu werfen', async () => {
    const outcome = await startRouter(
      {
        binary: 'C:/gibt/es/nicht/i2pd.exe',
        config: 'C:/gibt/es/nicht/i2pd.conf',
        certsDir: 'C:/gibt/es/nicht/certificates',
        dataDir: 'C:/tmp/secuchat-test/i2pd',
        logFile: 'C:/tmp/secuchat-test/i2pd/i2pd.log',
      },
      { samPort: 59999, timeoutMs: 1000 },
    );
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toContain('i2pd.exe');
  });
});

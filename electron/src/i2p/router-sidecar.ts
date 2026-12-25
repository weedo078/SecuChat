/**
 * Router-Sidecar — startet den mitgelieferten i2pd-Router (Spec 007).
 *
 * Hintergrund: Mit der Spec-001-Migration (i2pd → SAM) fiel das Router-
 * Bundling ersatzlos weg — der Windows-Installer lieferte nur die App und
 * der Fehlerdialog verwies auf ein Skript, das im Paket gar nicht lag.
 * Seit Spec 007 liegt i2pd als ExtraResource im Paket und wird von hier
 * als Kind-Prozess gestartet.
 *
 * Wichtig: dieses Modul enthält KEIN Wire-Protokoll. Der Sidecar stellt nur
 * den SAM-Port bereit; gesprochen wird weiter über packages/shared-i2p
 * (Verfassung Art. II — Protokoll-Parität).
 *
 * Ein bereits laufender Router wird NICHT verdrängt: antwortet auf dem
 * SAM-Port schon etwas, wird kein zweiter Router gestartet (US3).
 */

import { spawn, type ChildProcess } from 'child_process';
import { createConnection } from 'net';
import { createWriteStream, existsSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';

export const SAM_HOST = '127.0.0.1';
export const SAM_PORT = 7656;

/** Maximale Wartezeit, bis der Router den SAM-Port öffnet (SC-001: 60 s). */
export const ROUTER_START_TIMEOUT_MS = 60_000;

/** Backoff für den Neustart, falls der Router unerwartet stirbt. */
const RESTART_BACKOFF_MS = [5000, 15000, 30000];

export type RouterStatus = 'unknown' | 'starting' | 'ready' | 'external' | 'failed';

export interface RouterPaths {
  binary: string;
  config: string;
  certsDir: string;
  dataDir: string;
  logFile: string;
}

export interface RouterOutcome {
  status: RouterStatus;
  message: string;
  error?: string;
  binaryPath?: string;
}

let currentStatus: RouterStatus = 'unknown';
let currentChild: ChildProcess | null = null;
let currentPaths: RouterPaths | null = null;
let stopping = false;
let restartAttempts = 0;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Pfade des mitgelieferten Routers.
 *
 * Gepackt:  <installDir>/resources/i2pd/  (= process.resourcesPath + 'i2pd')
 * Dev:      <repo>/electron/resources/i2pd/  (= appPath + 'resources/i2pd')
 *
 * Die Router-Daten (Keys, NetDB) liegen unterhalb von userData, nicht im
 * Installationsordner (FR-006) — sonst wären sie beim Update verloren.
 *
 * Auf Nicht-Windows-Systemen gibt es keinen gebündelten Router: dort kommt
 * der Router aus dem Systempaket (apt install i2pd).
 */
export function resolveRouterPaths(input: {
  platform: NodeJS.Platform;
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
  userData: string;
}): RouterPaths | null {
  if (input.platform !== 'win32') return null;
  const base = input.packaged
    ? join(input.resourcesPath, 'i2pd')
    : join(input.appPath, 'resources', 'i2pd');
  const dataDir = join(input.userData, 'i2pd');
  return {
    binary: join(base, 'i2pd.exe'),
    config: join(base, 'i2pd.conf'),
    certsDir: join(base, 'certificates'),
    dataDir: dataDir,
    logFile: join(dataDir, 'i2pd.log'),
  };
}

/**
 * Argumentliste für den i2pd-Kindprozess.
 *
 * SAM wird explizit gesetzt (i2pd-Doku: 'SAM is off if not specified' gilt
 * für sam.port). HTTP- und SOCKS-Proxy bleiben aus — SecuChat nutzt SAM,
 * und jeder offene Port ist eine zusätzliche Angriffsfläche. Der I2CP-Port
 * bleibt aktiv, damit der Legacy-Backend-Pfad (SECUCHAT_I2P_BACKEND=i2cp)
 * weiterhin funktioniert.
 */
export function buildRouterArgs(paths: RouterPaths, samPort: number = SAM_PORT): string[] {
  return [
    '--conf=' + paths.config,
    '--certsdir=' + paths.certsDir,
    '--datadir=' + paths.dataDir,
    '--sam.enabled=true',
    '--sam.address=' + SAM_HOST,
    '--sam.port=' + samPort,
    '--i2cp.enabled=true',
    '--i2cp.port=7654',
    '--httpproxy.enabled=false',
    '--socksproxy.enabled=false',
    '--bob.enabled=false',
    '--log=stdout',
    '--loglevel=info',
  ];
}

/**
 * TCP-Sonde: antwortet auf dem SAM-Port ein Router?
 * (Ersetzt den teuren SAM-Handshake für die reine Erreichbarkeit.)
 */
export function isSamReachable(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = createConnection({ host: host, port: port });
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

export function getRouterStatus(): RouterStatus {
  return currentStatus;
}

export function getRouterLogPath(): string | null {
  return currentPaths ? currentPaths.logFile : null;
}

/**
 * Startet den mitgelieferten Router — oder stellt fest, dass schon einer
 * läuft.
 */
export async function startRouter(
  paths: RouterPaths,
  options: { samPort?: number; timeoutMs?: number } = {},
): Promise<RouterOutcome> {
  const samPort = options.samPort ?? SAM_PORT;
  const timeoutMs = options.timeoutMs ?? ROUTER_START_TIMEOUT_MS;

  if (await isSamReachable(SAM_HOST, samPort)) {
    currentStatus = 'external';
    return {
      status: 'external',
      message:
        'Ein I2P-Router antwortet bereits auf ' + SAM_HOST + ':' + samPort +
        ' — der vorhandene Router wird verwendet.',
    };
  }

  if (!existsSync(paths.binary)) {
    currentStatus = 'failed';
    return {
      status: 'failed',
      error: 'Router-Binary fehlt: ' + paths.binary,
      message: 'Der mitgelieferte I2P-Router wurde nicht gefunden.',
    };
  }

  mkdirSync(paths.dataDir, { recursive: true });
  currentPaths = paths;
  currentStatus = 'starting';

  const args = buildRouterArgs(paths, samPort);
  let child: ChildProcess;
  try {
    child = spawn(paths.binary, args, {
      cwd: dirname(paths.binary),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    currentStatus = 'failed';
    return {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
      message: 'Der I2P-Router konnte nicht gestartet werden.',
    };
  }

  const logStream = createWriteStream(paths.logFile, { flags: 'a' });
  child.stdout?.on('data', (chunk: Buffer) => logStream.write(chunk));
  child.stderr?.on('data', (chunk: Buffer) => logStream.write(chunk));

  // Der Fehler landet in einem Callback; TypeScript verfolgt die Zuweisung
  // dort nicht, deshalb wird der Wert ueber einen typisierten Behaelter
  // gelesen (Typabfrage beim Zugriff).
  const spawnResult: { error: Error | null } = { error: null };
  child.on('error', (error: Error) => {
    spawnResult.error = error;
  });

  child.on('exit', (code) => {
    logStream.end();
    if (currentChild === child) currentChild = null;
    if (!stopping && code !== 0) {
      scheduleRestart();
    }
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const spawnError = spawnResult.error as Error | null;
    if (spawnError) {
      currentStatus = 'failed';
      return {
        status: 'failed',
        error: spawnError.message,
        message: 'Der I2P-Router konnte nicht gestartet werden.',
      };
    }
    if (child.exitCode !== null) {
      currentStatus = 'failed';
      return {
        status: 'failed',
        error: 'Router-Prozess beendete sich (Exit-Code ' + child.exitCode + '). Log: ' + paths.logFile,
        message: 'Der I2P-Router wurde unerwartet beendet.',
      };
    }
    if (await isSamReachable(SAM_HOST, samPort, 1000)) {
      currentChild = child;
      currentStatus = 'ready';
      restartAttempts = 0;
      return {
        status: 'ready',
        message: 'I2P-Router gestartet (SAM auf ' + SAM_HOST + ':' + samPort + ').',
        binaryPath: paths.binary,
      };
    }
    await delay(500);
  }

  currentStatus = 'failed';
  try {
    child.kill();
  } catch {
    // Prozess bereits beendet — ignorieren.
  }
  return {
    status: 'failed',
    error: 'Router hat den SAM-Port nicht rechtzeitig geoeffnet. Log: ' + paths.logFile,
    message: 'Der I2P-Router wurde nicht rechtzeitig bereit.',
  };
}

/**
 * Beendet den von uns gestarteten Router. Ein extern gestarteter Router
 * wird nicht angefasst (FR-005).
 */
export function stopRouter(): void {
  stopping = true;
  if (currentChild) {
    try {
      currentChild.kill();
    } catch {
      // Bereits beendet.
    }
    currentChild = null;
  }
}

/**
 * Startet den Router nach einem unerwarteten Tod erneut (max. 3 Versuche,
 * Backoff 5/15/30 s).
 */
function scheduleRestart(): void {
  if (restartAttempts >= RESTART_BACKOFF_MS.length) {
    currentStatus = 'failed';
    return;
  }
  const delayMs = RESTART_BACKOFF_MS[restartAttempts];
  restartAttempts += 1;
  const paths = currentPaths;
  setTimeout(() => {
    if (stopping || !paths) return;
    void startRouter(paths);
  }, delayMs);
}

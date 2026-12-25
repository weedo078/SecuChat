#!/usr/bin/env node
/**
 * Fetch the pinned i2pd release and lay it out for the Electron package:
 *
 *   electron/resources/i2pd/i2pd.exe
 *   electron/resources/i2pd/i2pd.conf
 *   electron/resources/i2pd/certificates/**
 *
 * Why a build-time download instead of a checked-in binary:
 *   - the repo stays free of 13 MB binaries,
 *   - the version is pinned in exactly one place,
 *   - the archive is verified against the upstream SHA512SUMS before use
 *     (Spec 007 FR-002 / SC-004).
 *
 * The upstream GPG signature (SHA512SUMS.asc) is NOT verified here - that
 * would need an OpenPGP dependency. The trust anchor is HTTPS plus the pinned
 * version; see specs/007-windows-desktop-router-installer/research.md.
 *
 * Layout notes (upstream README): i2pd expects its config file and the
 * certificates folder NEXT TO THE EXECUTABLE. The release archive ships both
 * under contrib/, so they are relocated here.
 *
 * Usage:
 *   node scripts/fetch-i2pd.mjs            # fetch if missing or outdated
 *   node scripts/fetch-i2pd.mjs --force    # re-download
 *   node scripts/fetch-i2pd.mjs --check    # verify an existing layout only
 *
 * Only Windows gets a bundled router. On Linux/macOS the router comes from
 * the system package manager (apt install i2pd); there is no official i2pd
 * Linux binary, so the script skips there instead of failing the build.
 */

import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const I2PD_VERSION = '3.0.0';
const I2PD_ASSET = 'i2pd_' + I2PD_VERSION + '_win64_mingw.zip';
const RELEASE_BASE = 'https://github.com/PurpleI2P/i2pd/releases/download/' + I2PD_VERSION;
const SEP = String.fromCharCode(92);
const NL = String.fromCharCode(10);

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..');
const RESOURCES_DIR = join(REPO_ROOT, 'electron', 'resources');
const TARGET_DIR = join(RESOURCES_DIR, 'i2pd');
const VERSION_STAMP = join(RESOURCES_DIR, '.i2pd-version');

const argv = process.argv.slice(2);
const force = argv.includes('--force');
const checkOnly = argv.includes('--check');

function log(msg) {
  process.stdout.write('[fetch-i2pd] ' + msg + NL);
}

function fail(msg) {
  process.stderr.write('[fetch-i2pd] FEHLER: ' + msg + NL);
  process.exit(1);
}

// -- Minimal ZIP reader (no third-party dependency) ------------------------
// Only what we need: stored (0) and deflate (8) entries.

function readZipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP: End-of-Central-Directory nicht gefunden');

  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];

  for (let i = 0; i < total; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('ZIP: ungueltiger Central-Header');
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');

    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw);
    else throw new Error('ZIP: nicht unterstuetzte Kompressionsmethode ' + method + ' bei ' + name);

    entries.push({ name: name, data: data });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// -- Download + verification ------------------------------------------------

async function download(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' bei ' + url);
  return Buffer.from(await res.arrayBuffer());
}

async function expectedSha512(assetName) {
  const sums = (await download(RELEASE_BASE + '/SHA512SUMS')).toString('utf8');
  for (const line of sums.split(NL)) {
    const parts = line.trim().split(' ').filter(Boolean);
    if (parts.length >= 2) {
      const name = parts[1].split('*').join('');
      if (name === assetName) return parts[0].toLowerCase();
    }
  }
  return null;
}

// -- Layout -----------------------------------------------------------------

/** Map an archive entry to its target path inside the package, or null when
 *  the entry is not shipped (web console, torrents, tunnels.d, README).
 *  i2pd needs the certificates to create its own router identity - without
 *  them it refuses to start. */
function wanted(name) {
  const n = name.split(SEP).join('/');
  if (n === 'i2pd.exe') return 'i2pd.exe';
  if (n === 'contrib/i2pd.conf') return 'i2pd.conf';
  if (n.startsWith('contrib/certificates/') && n.endsWith('.crt')) {
    return 'certificates/' + n.slice('contrib/certificates/'.length);
  }
  return null;
}

function currentLayoutOk() {
  if (!existsSync(join(TARGET_DIR, 'i2pd.exe'))) return false;
  if (!existsSync(join(TARGET_DIR, 'i2pd.conf'))) return false;
  if (!existsSync(join(TARGET_DIR, 'certificates'))) return false;
  if (!existsSync(VERSION_STAMP)) return false;
  return readFileSync(VERSION_STAMP, 'utf8').trim() === I2PD_VERSION;
}

async function main() {
  if (process.platform !== 'win32') {
    log('Plattform ' + process.platform + ': kein gebuendelter Router (Systempaket nutzen). Uebersprungen.');
    return;
  }

  if (checkOnly) {
    if (currentLayoutOk()) {
      log('Layout OK (i2pd ' + I2PD_VERSION + ') in ' + relative(REPO_ROOT, TARGET_DIR));
      return;
    }
    fail('Layout fehlt oder ist veraltet - ohne --force ausfuehren.');
  }

  if (currentLayoutOk() && !force) {
    log('i2pd ' + I2PD_VERSION + ' bereits vorhanden (uebersprungen). Neuladen: --force');
    return;
  }

  log('Lade i2pd ' + I2PD_VERSION + ' ...');
  const archive = await download(RELEASE_BASE + '/' + I2PD_ASSET);
  log('Archiv: ' + (archive.length / 1048576).toFixed(1) + ' MB');

  const expected = await expectedSha512(I2PD_ASSET);
  if (!expected) {
    fail('Kein SHA512-Eintrag fuer ' + I2PD_ASSET + ' in SHA512SUMS - Integritaet nicht pruefbar.');
  }
  const actual = createHash('sha512').update(archive).digest('hex');
  if (actual !== expected) {
    fail('SHA512-Abweichung fuer ' + I2PD_ASSET + NL + '  erwartet: ' + expected + NL + '  erhalten: ' + actual);
  }
  log('SHA512 stimmt mit SHA512SUMS des Releases ueberein.');

  const entries = readZipEntries(archive);
  const plan = [];
  for (const entry of entries) {
    const dest = wanted(entry.name);
    if (dest) plan.push({ dest: dest, data: entry.data });
  }
  const dests = plan.map(function (p) { return p.dest; });
  if (!dests.includes('i2pd.exe')) fail('i2pd.exe nicht im Archiv enthalten.');
  if (!dests.includes('i2pd.conf')) fail('contrib/i2pd.conf nicht im Archiv enthalten.');
  if (!dests.some(function (d) { return d.startsWith('certificates/'); })) {
    fail('certificates/ nicht im Archiv enthalten - i2pd kann ohne sie keine Router-Identitaet erzeugen.');
  }

  rmSync(TARGET_DIR, { recursive: true, force: true });
  mkdirSync(TARGET_DIR, { recursive: true });
  for (const item of plan) {
    const dest = join(TARGET_DIR, ...item.dest.split('/'));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, item.data);
  }
  mkdirSync(RESOURCES_DIR, { recursive: true });
  writeFileSync(VERSION_STAMP, I2PD_VERSION + NL, 'utf8');

  log('Layout erstellt: ' + plan.length + ' Dateien in ' + relative(REPO_ROOT, TARGET_DIR));
}

main().catch(function (err) { fail(err instanceof Error ? err.message : String(err)); });

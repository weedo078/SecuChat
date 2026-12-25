import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadSamIdentity,
  saveSamIdentity,
  IDENTITY_FILE,
  IDENTITY_PUB_FILE,
} from './sam-identity';

describe('SAM-Identitaet (Desktop)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = join(tmpdir(), 'secuchat-identity-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    await fs.mkdir(dir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('legt beide Haelften ab und laedt sie wieder', async () => {
    const identity = { privB64: 'PRIV-KEY', pubB64: 'PUB-KEY' };
    await saveSamIdentity(dir, identity);
    expect(await loadSamIdentity(dir)).toEqual(identity);
  });

  it('liefert null, wenn nur der private Key vorliegt (Alt-Installation)', async () => {
    await fs.writeFile(join(dir, IDENTITY_FILE), 'PRIV-KEY', 'utf8');
    expect(await loadSamIdentity(dir)).toBeNull();
  });

  it('liefert null bei leeren Dateien', async () => {
    await fs.writeFile(join(dir, IDENTITY_FILE), '', 'utf8');
    await fs.writeFile(join(dir, IDENTITY_PUB_FILE), 'PUB-KEY', 'utf8');
    expect(await loadSamIdentity(dir)).toBeNull();
  });

  it('liefert null, wenn nichts existiert', async () => {
    expect(await loadSamIdentity(dir)).toBeNull();
  });

  it('ersetzt einen unvollstaendigen Altbestand vollstaendig', async () => {
    await fs.writeFile(join(dir, IDENTITY_FILE), 'ALT-PRIV', 'utf8');
    await saveSamIdentity(dir, { privB64: 'NEU-PRIV', pubB64: 'NEU-PUB' });
    expect(await loadSamIdentity(dir)).toEqual({ privB64: 'NEU-PRIV', pubB64: 'NEU-PUB' });
  });

  it('schreibt den oeffentlichen Schluessel in eine eigene Datei', async () => {
    await saveSamIdentity(dir, { privB64: 'PRIV-KEY', pubB64: 'PUB-KEY' });
    const pub = await fs.readFile(join(dir, IDENTITY_PUB_FILE), 'utf8');
    expect(pub.trim()).toBe('PUB-KEY');
  });
});

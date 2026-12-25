/**
 * SAM-Identität des Electron-Desktop (Spec 007 / FR-016).
 *
 * WICHTIG: Es müssen BEIDE Haelften persistiert werden — privater und
 * oeffentlicher Destination-Key:
 *
 *   - i2pd beantwortet SESSION CREATE mit DESTINATION=<PRIVATE Keys>
 *     (libi2pd_client/SAM.h, SAM.cpp:516). Der oeffentliche Schluessel kommt
 *     also aus DEST GENERATE.
 *   - Der shared-i2p-Client braucht beim Restore den oeffentlichen Schluessel,
 *     sonst bleibt `dest` leer und er wirft
 *     'SESSION STATUS without public destination' — die Session fällt dann in
 *     einer Endlosschleife ab (ready -> reconnecting -> ready -> ...).
 *
 * Frueher persistierte die Desktop-App nur den privaten Key. Ergebnis: nach
 * jedem Neustart brach die SAM-Verbindung ab, die App meldete 'I2P session
 * start timed out (SAM)'.
 *
 * Liegt nur der private Key vor (Alt-Installation), ist die Identitaet nicht
 * wiederherstellbar — loadSamIdentity liefert dann null, der Client erzeugt
 * eine neue Destination (einmaliger Adresswechsel; die alte b32 war ohnehin
 * unbenutzbar, weil die Session nie stand).
 */

import { promises as fs } from 'node:fs';
import { join } from 'node:path';

/** Privater Destination-Key (base64). */
export const IDENTITY_FILE = 'sam_identity.b64';

/** Oeffentlicher Destination-Key (base64) — Pflicht fuer den Restore. */
export const IDENTITY_PUB_FILE = 'sam_identity.pub.b64';

export interface SamIdentity {
  privB64: string;
  pubB64: string;
}

/**
 * Liest die Identitaet — nur wenn BEIDE Haelften vorhanden sind.
 */
export async function loadSamIdentity(dir: string): Promise<SamIdentity | null> {
  try {
    const priv = (await fs.readFile(join(dir, IDENTITY_FILE), 'utf8')).trim();
    const pub = (await fs.readFile(join(dir, IDENTITY_PUB_FILE), 'utf8')).trim();
    if (!priv || !pub) return null;
    return { privB64: priv, pubB64: pub };
  } catch {
    return null;
  }
}

/**
 * Schreibt beide Haelften. Ein unvollstaendiger Altbestand (nur priv) wird
 * dabei ersetzt — sonst bliebe die Identitaet dauerhaft unbrauchbar.
 */
export async function saveSamIdentity(dir: string, identity: SamIdentity): Promise<void> {
  await fs.writeFile(join(dir, IDENTITY_FILE), identity.privB64, 'utf8');
  await fs.writeFile(join(dir, IDENTITY_PUB_FILE), identity.pubB64, 'utf8');
}

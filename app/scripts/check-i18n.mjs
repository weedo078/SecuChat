/**
 * i18n-Abdeckungsprüfung (FR-015).
 *
 * Sammelt alle `t('…')`-Aufrufe im Quellcode und vergleicht sie mit den
 * Katalogen in `src/locales/{de,en}.json`. Fehlende oder nur einseitig
 * vorhandene Schlüssel führen zu Exit-Code 1 — so kann kein Schlüssel still
 * als „common.foo" in der Oberfläche landen.
 *
 * Aufruf: `npm run i18n:check`
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '..', 'src');
const localesDir = join(srcDir, 'locales');

function collectFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...collectFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

function collectKeys(files) {
  const keys = new Map();
  const keyRe = /\bt\(\s*['"`]([a-zA-Z0-9_.\-]+)['"`]/g;
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    let match;
    while ((match = keyRe.exec(content)) !== null) {
      if (!keys.has(match[1])) {
        keys.set(match[1], new Set());
      }
      keys.get(match[1]).add(file.replace(resolve(here, '..') + '\\', '').replace(/\\/g, '/'));
    }
  }
  return keys;
}

function flatten(obj, prefix = '') {
  const flat = new Map();
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of flatten(value, path)) {
        flat.set(k, v);
      }
    } else {
      flat.set(path, value);
    }
  }
  return flat;
}

const used = collectKeys(collectFiles(srcDir));
const de = flatten(JSON.parse(readFileSync(join(localesDir, 'de.json'), 'utf8')));
const en = flatten(JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8')));

const missingDe = [];
const missingEn = [];

for (const [key, files] of used) {
  if (!de.has(key)) missingDe.push({ key, files: [...files] });
  if (!en.has(key)) missingEn.push({ key, files: [...files] });
}

const onlyDe = [...de.keys()].filter((key) => !en.has(key));
const onlyEn = [...en.keys()].filter((key) => !de.has(key));

console.log(`i18n-Abdeckung: ${used.size} verwendete Schlüssel, ${de.size} (de) / ${en.size} (en) definiert`);
console.log('');

if (missingDe.length > 0) {
  console.error(`In de.json fehlen ${missingDe.length} Schlüssel:`);
  for (const { key, files } of missingDe) {
    console.error(`  - ${key}  (${files.join(', ')})`);
  }
  console.error('');
}

if (missingEn.length > 0) {
  console.error(`In en.json fehlen ${missingEn.length} Schlüssel:`);
  for (const { key, files } of missingEn) {
    console.error(`  - ${key}  (${files.join(', ')})`);
  }
  console.error('');
}

if (onlyDe.length > 0 || onlyEn.length > 0) {
  if (onlyDe.length > 0) {
    console.error(`Nur in de.json vorhanden: ${onlyDe.join(', ')}`);
  }
  if (onlyEn.length > 0) {
    console.error(`Nur in en.json vorhanden: ${onlyEn.join(', ')}`);
  }
  console.error('');
}

if (missingDe.length > 0 || missingEn.length > 0 || onlyDe.length > 0 || onlyEn.length > 0) {
  process.exit(1);
}

console.log('Alle verwendeten Schlüssel sind in beiden Katalogen vorhanden.');
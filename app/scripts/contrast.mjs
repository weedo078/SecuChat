/**
 * Kontrast-Prüfung der Theme-Tokens (FR-001, SC-001).
 *
 * Liest die Tokens aus `src/index.css` und berechnet für jedes geforderte
 * Paar den WCAG-2.x-Kontrast. Verstöße führen zu Exit-Code 1 — damit sind die
 * Fixes aus dem Audit (C1: `--destructive-foreground`, Primär-Fix) dauerhaft
 * gegen Regression geschützt.
 *
 * Aufruf: `npm run contrast`
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cssPath = resolve(here, '..', 'src', 'index.css');
const css = readFileSync(cssPath, 'utf8');

/** Extrahiert `--token: wert;` aus dem `:root`-Block. */
function parseTokens(source) {
  const rootMatch = source.match(/:root\s*\{([\s\S]*?)\n\}/);
  const scope = rootMatch ? rootMatch[1] : source;
  const tokens = new Map();
  const tokenRe = /--([a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let match;
  while ((match = tokenRe.exec(scope)) !== null) {
    tokens.set(match[1], match[2].trim());
  }
  return tokens;
}

/** `hsl(h s% l%)` → [r, g, b] (0–255). */
function hslToRgb(value) {
  const match = value.match(/hsl\(\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%/i);
  if (!match) return null;
  const h = ((Number(match[1]) % 360) + 360) % 360;
  const s = Number(match[2]) / 100;
  const l = Number(match[3]) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

/** Relative Luminanz nach WCAG 2.x. */
function luminance([r, g, b]) {
  const channel = (value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Kontrastverhältnis zweier Farben (1–21). */
function contrastRatio(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

const tokens = parseTokens(css);

/**
 * Geprüfte Paare: [Vordergrund, Hintergrund, Mindestverhältnis, Begründung]
 * 4.5 = Text bis 17 pt, 3 = große Schrift / fett / UI-Grafik (WCAG 1.4.3, 1.4.11).
 */
const PAIRS = [
  ['foreground', 'background', 4.5, 'Fließtext'],
  ['card-foreground', 'card', 4.5, 'Text in Karten'],
  ['popover-foreground', 'popover', 4.5, 'Text in Popovers'],
  ['primary-foreground', 'primary', 4.5, 'Text auf Primäraktion (Audit C1-Fix)'],
  ['secondary-foreground', 'secondary', 4.5, 'Text auf Sekundäraktion'],
  ['muted-foreground', 'muted', 4.5, 'Sekundärtext auf Muted'],
  ['accent-foreground', 'accent', 4.5, 'Text auf Akzent'],
  ['destructive-foreground', 'destructive', 4.5, 'Text auf Zerstörer-Aktion (Audit C1)'],
  ['sidebar-foreground', 'sidebar-background', 4.5, 'Text in der Sidebar'],
  ['sidebar-primary-foreground', 'sidebar-primary', 4.5, 'Text auf Sidebar-Primäraktion'],
  ['sidebar-accent-foreground', 'sidebar-accent', 4.5, 'Text auf Sidebar-Akzent'],
  ['muted-foreground', 'background', 4.5, 'Sekundärtext auf Hintergrund'],
  ['muted-foreground', 'card', 4.5, 'Sekundärtext auf Karte'],
  ['input', 'background', 3, 'Eingabefeldrahmen (identifiziert das Feld)'],
  ['input', 'card', 3, 'Eingabefeldrahmen auf Karte'],
  ['ring', 'background', 3, 'Fokusring'],
  ['primary', 'background', 3, 'Primärfarbe als Grafik'],
  ['destructive', 'background', 3, 'Zerstörerfarbe als Grafik'],
  ['destructive', 'card', 3, 'Zerstörerfarbe auf Karte'],
];

/**
 * Rein dekorative Trenner: WCAG 1.4.11 gilt nur für Grafiken, die ein
 * Bedienelement erkennbar machen. Trennlinien zwischen Zeilen sind das nicht —
 * sie werden deshalb nur zur Information ausgewiesen.
 */
const INFO_PAIRS = [
  ['border', 'background'],
  ['border', 'card'],
];

const failures = [];
const lines = [];

for (const [fgName, bgName, min, reason] of PAIRS) {
  const fgRaw = tokens.get(fgName);
  const bgRaw = tokens.get(bgName);
  if (!fgRaw || !bgRaw) {
    failures.push(`Token fehlt: --${fgName} oder --${bgName}`);
    continue;
  }
  const fg = hslToRgb(fgRaw);
  const bg = hslToRgb(bgRaw);
  if (!fg || !bg) {
    failures.push(`Token nicht lesbar: --${fgName}=${fgRaw} / --${bgName}=${bgRaw}`);
    continue;
  }
  const ratio = contrastRatio(fg, bg);
  const ok = ratio >= min;
  lines.push(
    `${ok ? 'OK  ' : 'FAIL'}  ${fgName} auf ${bgName}: ${ratio.toFixed(2)}:1 (nötig ${min}:1) — ${reason}`
  );
  if (!ok) {
    failures.push(
      `${fgName} auf ${bgName}: ${ratio.toFixed(2)}:1 < ${min}:1 (${reason})`
    );
  }
}

console.log('Kontrast-Prüfung der Theme-Tokens (WCAG 2.x)');
console.log('Quelle: src/index.css');
console.log('');
console.log(lines.join('\n'));
console.log('');

for (const [fgName, bgName] of INFO_PAIRS) {
  const fg = hslToRgb(tokens.get(fgName) ?? '');
  const bg = hslToRgb(tokens.get(bgName) ?? '');
  if (!fg || !bg) continue;
  const ratio = contrastRatio(fg, bg);
  console.log(
    `INFO  ${fgName} auf ${bgName}: ${ratio.toFixed(2)}:1 — dekorativer Trenner (kein Mindestwert nach WCAG 1.4.11)`
  );
}
console.log('');

if (failures.length > 0) {
  console.error(`${failures.length} Verstoß(e):`);
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  process.exit(1);
}

console.log(`Alle ${PAIRS.length} Token-Paare erfüllen die Mindestwerte.`);
import { describe, expect, it } from 'vitest';
import { defineWireSuite } from './wire-suite.js';
import { nodeFixture } from './fixtures.js';
import { createNodeAdapter } from '../src/adapters/node-adapter.js';

// SC-001: dieselbe Suite wie gegen den Capacitor-Adapter — nur die Fixture ändert sich.
defineWireSuite(nodeFixture());

// Zusatz (line-only): FR-001 NAMING LOOKUP direkt am Kontrollkanal.
describe('node adapter extras (line transport capabilities)', () => {
  it('probe fails gracefully against a closed port', async () => {
    const adapter = createNodeAdapter({ port: 1, connectTimeoutMs: 250 });
    expect(await adapter.probe()).toBe(false);
  });
});

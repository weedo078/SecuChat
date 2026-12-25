import { describe, expect, it } from 'vitest';
import { defineWireSuite } from './wire-suite.js';
import { capacitorFixture } from './fixtures.js';
import { createCapacitorAdapter, type CapacitorSamPlugin } from '../src/adapters/capacitor-adapter.js';
import { createMockPluginPair } from './mock-plugin.js';
import { SamUnsupportedError } from '../src/sam/types.js';

// SC-001: identische Suite wie gegen den Node-Adapter — nur die Fixture ändert sich.
defineWireSuite(capacitorFixture());

describe('capacitor adapter extras', () => {
  it('naming lookup is unsupported by the native plugin (documented deviation)', async () => {
    const { a } = createMockPluginPair();
    const transport = createCapacitorAdapter({ plugin: a as CapacitorSamPlugin });
    await expect(transport.namingLookup('abc.b32.i2p')).rejects.toBeInstanceOf(SamUnsupportedError);
  });

  it('probe reflects daemon availability', async () => {
    const { a, daemon } = createMockPluginPair();
    const transport = createCapacitorAdapter({ plugin: a as CapacitorSamPlugin });
    expect(await transport.probe()).toBe(true);
    daemon.setDown(true);
    expect(await transport.probe()).toBe(false);
  });
});

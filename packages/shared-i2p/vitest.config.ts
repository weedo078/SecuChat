import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 20000,
    hookTimeout: 20000
    // Real event loop everywhere; lifecycle tests use an injected ManualClock
    // instead of global fake timers so the identical wire suite can run
    // against the Node TCP adapter without timer hacks.
  }
});

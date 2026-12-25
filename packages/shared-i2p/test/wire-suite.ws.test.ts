import { defineWireSuite } from './wire-suite.js';
import { wsFixture } from './fixtures.js';

// FR-009: Web/PWA-Fallback über denselben Adapter-Contract (sam-proxy-Semantik).
defineWireSuite(wsFixture());

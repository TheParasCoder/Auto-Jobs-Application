import { defineProject } from 'vitest/config';

export default defineProject({
  // The same build-time constants the Vite build injects; tests run as a dev-auth build against a
  // reserved host name that can never resolve.
  define: {
    __JAA_TARGET__: JSON.stringify('local-test'),
    __JAA_API_ORIGIN__: JSON.stringify('https://api.jaa-unit.example'),
    __JAA_DEV_AUTH__: 'true',
    __JAA_VERSION__: JSON.stringify('0.0.0'),
  },
  test: {
    name: 'extension',
    // Component tests opt in to a DOM with `// @vitest-environment jsdom` on their first line.
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
    unstubGlobals: true,
    restoreMocks: true,
    testTimeout: 15_000,
  },
});

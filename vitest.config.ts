import { defineConfig } from 'vitest/config';

// Integration tests start an in-process PostgreSQL (PGlite, ~0.5 GB each): keep the worker count modest.
const maxWorkers = Number(process.env.VITEST_MAX_WORKERS ?? 3);

export default defineConfig({
  test: {
    // Each listed directory with a vitest.config.ts is one project (e2e is Playwright, not Vitest).
    projects: ['packages/*', 'apps/*', 'fixtures'],
    passWithNoTests: true,
    maxWorkers,
    coverage: {
      provider: 'v8',
      include: ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', '**/testing/**', '**/testing.ts'],
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
    },
  },
});

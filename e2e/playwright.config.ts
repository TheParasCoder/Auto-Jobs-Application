import { defineConfig } from '@playwright/test';

import { API_PORT, FIXTURES_PORT, REPO_ROOT, SAMPLE_EMPLOYER_KEY, STACK_READY_LINE } from './support/env.ts';

const CI = process.env['CI'] !== undefined && process.env['CI'] !== '' && process.env['CI'] !== 'false';

// The extension under test is the local-test build (built by globalSetup), loaded into Chrome for
// Testing in new headless mode (`channel: 'chromium'` in support/fixtures.ts). The backend is the lite
// stack on the fixed loopback ports the local-test build calls.
export default defineConfig({
  testDir: './tests',
  // CI uploads exactly these two folders when the job fails.
  outputDir: './test-results',
  globalSetup: './support/global-setup.ts',
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  // Each worker runs its own Chromium; the backend is shared (each test has its own accounts).
  workers: CI ? 1 : 2,
  // CV parsing, searches and the automatic run happen in the stack's worker loop.
  timeout: 90_000,
  expect: { timeout: 10_000 },
  globalTimeout: CI ? 15 * 60_000 : 0,
  reporter: CI
    ? [['github'], ['list'], ['html', { open: 'never', outputFolder: './playwright-report' }]]
    : [['list'], ['html', { open: 'never', outputFolder: './playwright-report' }]],
  use: {
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'extension' }],
  webServer: [
    {
      name: 'stack',
      command: 'pnpm exec tsx e2e/server/stack-server.ts',
      cwd: REPO_ROOT,
      // Only the line printed after the extra accounts exist means "ready". A busy port makes the
      // stack exit with a one-line message, which fails the run at once.
      wait: { stdout: new RegExp(STACK_READY_LINE) },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      env: {
        PORT: String(API_PORT),
        FIXTURES_PORT: String(FIXTURES_PORT),
        // Always PGlite in memory: a fresh database per run, whatever the shell has set.
        DATABASE_URL: '',
        LOG_LEVEL: 'warn',
        SAMPLE_EMPLOYER_API_KEY: SAMPLE_EMPLOYER_KEY,
        // Every request of every test comes from 127.0.0.1.
        RATE_LIMIT_GENERAL_PER_MINUTE: '100000',
        RATE_LIMIT_AUTH_PER_MINUTE: '10000',
        RATE_LIMIT_UPLOADS_PER_HOUR: '10000',
        RATE_LIMIT_SEARCHES_PER_HOUR: '10000',
      },
    },
  ],
});

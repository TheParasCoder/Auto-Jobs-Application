// Builds the unpacked local-test extension for this run into e2e/.extension (never into
// apps/extension/dist, which developers' watch builds own). Skipped when E2E_EXTENSION_DIR names a
// build made beforehand, e.g. `pnpm --filter @jaa/extension build:local-test` ->
// E2E_EXTENSION_DIR=apps/extension/dist/local-test.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { EXTENSION_BUILD_ROOT, EXTENSION_DIR, EXTENSION_ID, REPO_ROOT } from './env.ts';

function checkManifest(): void {
  const manifestFile = path.join(EXTENSION_DIR, 'manifest.json');
  if (!existsSync(manifestFile)) {
    throw new Error(`No manifest.json in ${EXTENSION_DIR}. Build the local-test extension first.`);
  }
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as { key?: unknown; name?: unknown };
  // Only the local-test build carries the committed key and talks to the loopback API.
  if (typeof manifest.key !== 'string' || !/local test/i.test(String(manifest.name))) {
    throw new Error(`${EXTENSION_DIR} is not a local-test build of the extension (id ${EXTENSION_ID}).`);
  }
}

export default function globalSetup(): void {
  const prebuilt = process.env['E2E_EXTENSION_DIR'];
  if (prebuilt === undefined || prebuilt === '') {
    const started = Date.now();
    const outRoot = EXTENSION_BUILD_ROOT.replaceAll('\\', '/');
    // One command line through the shell, so that pnpm's .cmd shim runs on Windows; every part is fixed.
    const result = spawnSync(
      `pnpm --filter @jaa/extension exec tsx scripts/build.ts local-test --out-root "${outRoot}"`,
      { cwd: REPO_ROOT, stdio: 'inherit', shell: true, timeout: 180_000 },
    );
    if (result.status !== 0) {
      throw new Error(
        `Building the local-test extension failed (exit ${String(result.status)}${
          result.error === undefined ? '' : `, ${result.error.message}`
        }).`,
      );
    }
    console.log(`e2e: local-test extension built in ${String(Date.now() - started)} ms -> ${EXTENSION_DIR}`);
  }
  checkManifest();
}

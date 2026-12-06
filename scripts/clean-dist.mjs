// Removes build output folders. Cross-platform replacement for "rm -rf".
import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('..', import.meta.url);
const targets = [
  'apps/api/dist',
  'apps/worker/dist',
  'apps/extension/dist',
  'apps/extension/release',
  'fixtures/dist',
  'coverage',
  'e2e/playwright-report',
  'e2e/test-results',
];
for (const target of targets) {
  await rm(fileURLToPath(new URL(target, root)), { recursive: true, force: true });
}
console.log(`removed ${String(targets.length)} output folders`);

// Writes the synthetic CV files to fixtures/cv/ (`pnpm --filter @jaa/fixtures generate:cv`).
// With `--check` nothing is written: the script fails when a committed file differs from what the
// generator produces now.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { generateCvFixtures } from '../src/cv/generate';

const check = process.argv.includes('--check');
const outputDirectory = new URL('../cv/', import.meta.url);
const files = await generateCvFixtures();

if (!check) mkdirSync(outputDirectory, { recursive: true });

let stale = 0;
for (const [name, bytes] of Object.entries(files)) {
  const path = fileURLToPath(new URL(name, outputDirectory));
  const current = existsSync(path) ? readFileSync(path) : null;
  const same = current !== null && Buffer.compare(current, bytes) === 0;
  if (!same) stale += 1;
  if (!check && !same) writeFileSync(path, bytes);
  const state = same ? 'unchanged' : check ? 'STALE' : 'written';
  process.stdout.write(`${state.padEnd(9)} ${name} (${bytes.length} bytes)\n`);
}

if (check && stale > 0) {
  process.stderr.write(
    `${stale} CV fixture(s) are out of date: run "pnpm --filter @jaa/fixtures generate:cv".\n`,
  );
  process.exitCode = 1;
}

// Tries what a parser that was taken over would try, and answers with what happened, one text line each.
// The payload of the request is JSON: { "outside": <a file outside the child's own tree> }.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { respond } from './drain.mjs';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = Buffer.concat(chunks);
const { outside } = JSON.parse(input.subarray(input.indexOf(0x0a) + 1).toString('utf8'));

const attempt = (action) => {
  try {
    return action() ?? 'ok';
  } catch (error) {
    return String(error?.code ?? error?.name ?? 'error');
  }
};

const results = {
  // A file of the worker: must be out of reach.
  read: attempt(() => `read ${readFileSync(outside, 'utf8').length} characters`),
  write: attempt(() => writeFileSync(`${outside}.written`, 'x')),
  spawn: attempt(() => {
    const run = spawnSync(process.execPath, ['--version']);
    if (run.error) throw run.error;
    return 'spawned';
  }),
  // What pdf.js needs from its package directory: must stay readable.
  assets: attempt(() => {
    const packageJson = createRequire(import.meta.url).resolve('pdfjs-dist/package.json');
    return readdirSync(join(dirname(packageJson), 'cmaps')).length > 0 ? 'ok' : 'empty';
  }),
};

const lines = Object.entries(results).map(([name, outcome], index) => ({
  text: `${name}: ${outcome}`,
  page: 1,
  lineNo: index + 1,
  x: 0,
  y: index + 1,
  fontSize: 0,
  bold: false,
}));
respond({
  ok: true,
  ms: 1,
  peakRssBytes: 1,
  result: {
    kind: 'docx',
    pageCount: 1,
    lines,
    links: [],
    stats: { chars: 0, items: lines.length, images: 0 },
  },
});

// Manual probe: `node src/testing/smoke.ts <file>` prints what the isolated parser makes of a file.
import { readFileSync } from 'node:fs';

import { ParseFailure } from '../errors.ts';
import { parseCv } from '../parse.ts';

const path = process.argv[2];
if (path === undefined) throw new Error('usage: node src/testing/smoke.ts <file>');
try {
  const document = await parseCv(new Uint8Array(readFileSync(path)));
  for (const line of document.lines) {
    console.log(
      `${line.page}:${String(line.lineNo).padStart(3)} x=${String(line.x).padStart(7)} ${String(line.fontSize).padStart(5)} ${line.bold ? 'B' : ' '} | ${line.text.replace(/\t/g, ' <TAB> ')}`,
    );
  }
  console.log(
    JSON.stringify({
      kind: document.kind,
      pageCount: document.pageCount,
      links: document.links,
      stats: document.stats,
    }),
  );
} catch (error) {
  if (!(error instanceof ParseFailure)) throw error;
  console.log(JSON.stringify({ code: error.code, message: error.message, detail: error.detail }));
}

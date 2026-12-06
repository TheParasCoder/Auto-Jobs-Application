// Valid JSON, wrong shape: a "document" that smuggles extra fields and a non-string line.
import { drainStdin, respond } from './drain.mjs';

await drainStdin();
respond({
  ok: true,
  ms: 1,
  peakRssBytes: 1,
  result: { kind: 'pdf', pageCount: 1, lines: [{ text: { toString: 'x' } }], links: [], stats: {} },
});

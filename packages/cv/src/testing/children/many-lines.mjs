// Answers with far more lines than any limit allows, as a parser that was taken over might.
import { drainStdin, respond } from './drain.mjs';

await drainStdin();
const lines = Array.from({ length: 20_000 }, (_, index) => ({
  text: 'ab',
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

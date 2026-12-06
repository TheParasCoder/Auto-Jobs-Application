// Answers with the names of its environment variables, one per text line.
import { drainStdin, respond } from './drain.mjs';

await drainStdin();
const lines = Object.keys(process.env).map((name, index) => ({
  text: name,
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

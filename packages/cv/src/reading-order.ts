// Reading-order reconstruction for positioned text items (deterministic, no dependencies).
//
// Coordinates: x grows to the right, y is the BASELINE and grows DOWNWARD (top-left origin),
// w is the advance width, h is the font size. Units are PDF points at scale 1.
//
// Algorithm (a constrained XY-cut):
//   1. group items into rows by baseline tolerance
//   2. find the best column gutter: the widest run of 1pt x-bins that at most `maxCrossFraction`
//      of the rows cover, with at least `minRowsPerColumn` rows entirely on each side
//   3. rows that span the gutter (full-width headings, paragraphs) cut the page into bands
//   4. a band is read column-major (left column, then right column; each side is ordered
//      recursively, so three columns work) unless it is "tabular": the rows of the narrow side
//      sit on the same baselines as rows of the wide side AND annotate them ("Job title ......
//      2019 - 2022", "Phone:   +91 ..."), in which case it is read row-major like any
//      single-column text. A sidebar that merely shares the baseline grid of the main column is
//      NOT tabular: gluing its rows to the rows beside it would mix two unrelated texts.
//   5. a short single-sided run of rows above the place where both columns start, separated
//      from the body by a large vertical gap, is a page header and is emitted first

export interface LayoutItem {
  str: string;
  x: number;
  /** baseline, top-left origin */
  y: number;
  w: number;
  /** font size */
  h: number;
  /** opaque font id, carried through for the caller */
  font?: string;
}

export interface LayoutLine {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** the runs the line was built from, left to right */
  items: LayoutItem[];
}

export interface LayoutOptions {
  /** baseline tolerance as a fraction of the smaller font size of the two items (default 0.35) */
  rowTolerance?: number;
  /** minimum gutter width in points (default: max(10, median font size)) */
  minGutter?: number;
  /** a gutter may be covered by at most this fraction of the rows (default 0.34) */
  maxCrossFraction?: number;
  /** each column needs at least this many rows (default 3) */
  minRowsPerColumn?: number;
  /** narrow-side rows sharing a baseline with a wide-side row => tabular (default 0.8) */
  tabularAlignment?: number;
  /** ... but only when the narrow side is label-like: median characters per row at most this (default 28) */
  tabularMaxLabelChars?: number;
  /**
   * ... and when it annotates the wide side instead of being a text of its own: at least this
   * fraction of its rows is a date or a "Label:" (default 0.6), or
   */
  tabularLabelFraction?: number;
  /** ... it never has more than this many rows in a row without a wide-only row between them (default 2). */
  tabularMaxRun?: number;
  /** recursion guard (default 4) */
  maxDepth?: number;
}

export interface LayoutResult {
  lines: LayoutLine[];
  text: string;
  /** number of column splits performed (0 = pure single column) */
  columnSplits: number;
  /** gutters that were used, as [x0, x1] */
  gutters: Array<[number, number]>;
}

interface Row {
  y: number;
  top: number;
  bottom: number;
  h: number;
  items: LayoutItem[];
}

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

function groupRows(items: LayoutItem[], tol: number): Row[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: Row[] = [];
  for (const it of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(it.y - last.y) <= Math.max(1.5, tol * Math.min(it.h, last.h))) {
      last.items.push(it);
      last.top = Math.min(last.top, it.y - it.h);
      last.bottom = Math.max(last.bottom, it.y);
      last.h = Math.max(last.h, it.h);
    } else {
      rows.push({ y: it.y, top: it.y - it.h, bottom: it.y, h: it.h, items: [it] });
    }
  }
  for (const r of rows) r.items.sort((a, b) => a.x - b.x);
  return rows;
}

function rowToLine(row: Row): LayoutLine {
  let text = '';
  let prevEnd = Number.NaN;
  for (const it of row.items) {
    if (text !== '') {
      const gap = it.x - prevEnd;
      const needsSpace = !/\s$/.test(text) && !/^\s/.test(it.str);
      if (gap > 2 * row.h)
        text = text.trimEnd() + '\t'; // a wide gap is meaningful ("title <tab> dates")
      else if (gap > 0.18 * row.h && needsSpace) text += ' ';
    }
    text += it.str;
    prevEnd = it.x + it.w;
  }
  const x0 = row.items[0]!.x;
  return {
    text: text.replace(/[ \xa0]+/g, ' ').trim(),
    x: x0,
    y: row.y,
    w: prevEnd - x0,
    h: row.h,
    items: row.items,
  };
}

interface Gutter {
  x0: number;
  x1: number;
}

function findGutter(rows: Row[], o: Required<LayoutOptions>, minGutter: number): Gutter | null {
  let minX = Infinity,
    maxX = -Infinity;
  for (const r of rows)
    for (const it of r.items) {
      minX = Math.min(minX, it.x);
      maxX = Math.max(maxX, it.x + it.w);
    }
  const base = Math.floor(minX);
  const n = Math.ceil(maxX) - base;
  if (!(n > 0) || n > 20000) return null;
  const cover = new Uint32Array(n);
  for (const r of rows) {
    const seen = new Uint8Array(n);
    for (const it of r.items) {
      const a = Math.max(0, Math.floor(it.x) - base),
        b = Math.min(n, Math.ceil(it.x + it.w) - base);
      for (let i = a; i < b; i++) seen[i] = 1;
    }
    for (let i = 0; i < n; i++) cover[i]! += seen[i]!;
  }
  const limit = Math.floor(o.maxCrossFraction * rows.length);
  let best: (Gutter & { score: number }) | null = null;
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const clear = i < n && cover[i]! <= limit;
    if (clear && start < 0) start = i;
    if (!clear && start >= 0) {
      const g: Gutter = { x0: base + start, x1: base + i };
      start = -1;
      if (g.x1 - g.x0 < minGutter) continue;
      let left = 0,
        right = 0;
      for (const r of rows) {
        const hasL = r.items.some((it) => it.x < g.x0),
          hasR = r.items.some((it) => it.x >= g.x0);
        const crosses = r.items.some((it) => it.x < g.x0 && it.x + it.w > g.x1);
        if (crosses) continue;
        if (hasL) left++;
        if (hasR) right++;
      }
      if (left < o.minRowsPerColumn || right < o.minRowsPerColumn) continue;
      const score = g.x1 - g.x0;
      if (!best || score > best.score) best = { ...g, score };
    }
  }
  return best && { x0: best.x0, x1: best.x1 };
}

const side = (it: LayoutItem, g: Gutter): 'L' | 'R' | 'X' =>
  it.x < g.x0 ? (it.x + it.w > g.x1 ? 'X' : 'L') : 'R';

const YEAR_TOKEN = /(?<!\d)(?:19|20)\d{2}(?!\d)/;
const OPEN_END_TOKEN = /\b(?:present|current|ongoing|till date|to date)\b/i;
const LABEL_END = /[:：]$/;

const rowText = (r: Row): string =>
  r.items
    .map((it) => it.str.trim())
    .join(' ')
    .trim();

/** A row that only makes sense next to another one: a date, a date range, or "Label:". */
const isAnnotation = (r: Row): boolean => {
  const text = rowText(r);
  return YEAR_TOKEN.test(text) || OPEN_END_TOKEN.test(text) || LABEL_END.test(text);
};

/** Same baseline. Much tighter than row grouping: table cells sit on the SAME baseline, neighbouring columns only nearly. */
const sameBaseline = (a: Row, b: Row): boolean =>
  Math.abs(a.y - b.y) <= Math.max(1, 0.15 * Math.min(a.h, b.h));

/**
 * "Label / dates" columns: the side with less text has short rows (a date range, a label), nearly
 * every one of them shares a baseline with a row on the other side, AND the short rows annotate the
 * other side instead of forming a text of their own. That last part is what tells a date column from
 * a sidebar set on the same baseline grid as the main column (same font size and leading: every row
 * lines up by construction). A sidebar is a run of consecutive rows that are neither dates nor
 * labels; annotations are dates or labels, or come one or two at a time ("Title ... City" over
 * "Employer ... Dates") with rows of the wide side alone between them.
 * Two columns of prose that share a baseline grid have long rows on both sides and are not tabular.
 */
function isTabular(left: Row[], right: Row[], o: Required<LayoutOptions>): boolean {
  const rowChars = (r: Row) => r.items.reduce((b, it) => b + it.str.trim().length, 0);
  const chars = (rows: Row[]) => rows.reduce((a, r) => a + rowChars(r), 0);
  const [narrow, wide] = chars(left) <= chars(right) ? [left, right] : [right, left];
  if (median(narrow.map(rowChars)) > o.tabularMaxLabelChars) return false;
  let aligned = 0;
  for (const r of narrow) if (wide.some((q) => sameBaseline(q, r))) aligned++;
  if (aligned / narrow.length < o.tabularAlignment) return false;

  if (narrow.filter(isAnnotation).length / narrow.length >= o.tabularLabelFraction) return true;
  // Longest run of narrow rows that follow each other without a row of the wide side alone between
  // them. Both sides are walked once, top to bottom.
  const sorted = [...narrow].sort((a, b) => a.y - b.y);
  const others = [...wide].sort((a, b) => a.y - b.y);
  let next = 0;
  let run = 1;
  let longest = 1;
  for (let i = 1; i < sorted.length; i++) {
    const above = sorted[i - 1]!;
    const below = sorted[i]!;
    while (next < others.length && others[next]!.y <= above.y) next++;
    let between = false;
    for (let k = next; k < others.length && others[k]!.y < below.y; k++) {
      if (!sameBaseline(others[k]!, above) && !sameBaseline(others[k]!, below)) {
        between = true;
        break;
      }
    }
    run = between ? 1 : run + 1;
    longest = Math.max(longest, run);
  }
  return longest <= o.tabularMaxRun;
}

function order(
  items: LayoutItem[],
  o: Required<LayoutOptions>,
  depth: number,
  out: LayoutLine[],
  gutters: Array<[number, number]>,
): void {
  const rows = groupRows(items, o.rowTolerance);
  const emitRows = (rs: Row[]) => {
    for (const r of rs) out.push(rowToLine(r));
  };
  if (rows.length < 2 * o.minRowsPerColumn || depth >= o.maxDepth) return emitRows(rows);

  const medH = median(items.map((it) => it.h));
  const minGutter = o.minGutter > 0 ? o.minGutter : Math.max(10, medH);
  const g = findGutter(rows, o, minGutter);
  if (!g) return emitRows(rows);

  // Rows spanning the gutter cut the page into bands.
  const bands: Row[][] = [];
  let current: Row[] = [];
  for (const r of rows) {
    if (r.items.some((it) => side(it, g) === 'X')) {
      if (current.length) bands.push(current);
      bands.push([r]);
      current = [];
    } else current.push(r);
  }
  if (current.length) bands.push(current);

  for (const band of bands) {
    let body = band;
    // Header peeling: rows above the point where both columns have started, cut at the last large gap.
    const firstL = body.findIndex((r) => r.items.some((it) => side(it, g) === 'L'));
    const firstR = body.findIndex((r) => r.items.some((it) => side(it, g) === 'R'));
    if (firstL >= 0 && firstR >= 0) {
      const k = Math.max(firstL, firstR);
      const tau = Math.max(8, medH);
      let cut = -1;
      for (let j = 0; j < k && j < 6; j++) if (body[j + 1]!.top - body[j]!.bottom >= tau) cut = j;
      if (cut >= 0) {
        emitRows(body.slice(0, cut + 1));
        body = body.slice(cut + 1);
      }
    }
    const L = body.flatMap((r) => r.items.filter((it) => side(it, g) === 'L'));
    const R = body.flatMap((r) => r.items.filter((it) => side(it, g) === 'R'));
    const lRows = groupRows(L, o.rowTolerance),
      rRows = groupRows(R, o.rowTolerance);
    const twoColumns =
      lRows.length >= o.minRowsPerColumn && rRows.length >= o.minRowsPerColumn && !isTabular(lRows, rRows, o);
    if (!twoColumns) {
      emitRows(body);
      continue;
    }
    gutters.push([g.x0, g.x1]);
    order(L, o, depth + 1, out, gutters);
    order(R, o, depth + 1, out, gutters);
  }
}

export function layoutPage(items: LayoutItem[], options: LayoutOptions = {}): LayoutResult {
  const o: Required<LayoutOptions> = {
    rowTolerance: options.rowTolerance ?? 0.35,
    minGutter: options.minGutter ?? 0,
    maxCrossFraction: options.maxCrossFraction ?? 0.34,
    minRowsPerColumn: options.minRowsPerColumn ?? 3,
    tabularAlignment: options.tabularAlignment ?? 0.8,
    tabularMaxLabelChars: options.tabularMaxLabelChars ?? 28,
    tabularLabelFraction: options.tabularLabelFraction ?? 0.6,
    tabularMaxRun: options.tabularMaxRun ?? 2,
    maxDepth: options.maxDepth ?? 4,
  };
  const usable = items.filter(
    (it) => it.str.trim() !== '' && Number.isFinite(it.x) && Number.isFinite(it.y) && it.h > 0,
  );
  const lines: LayoutLine[] = [];
  const gutters: Array<[number, number]> = [];
  order(usable, o, 0, lines, gutters);
  const kept = lines.filter((l) => l.text !== '');
  return { lines: kept, text: kept.map((l) => l.text).join('\n'), columnSplits: gutters.length, gutters };
}

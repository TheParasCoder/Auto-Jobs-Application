// DOCX text extraction: paragraphs, tables, headers, footers and hyperlinks from WordprocessingML.
// Nothing is rendered, no relationship target is opened, no field or macro is evaluated.
import type { SaxesTagNS } from 'saxes';

import { ParseFailure, tooLarge } from './errors.ts';
import { DEFAULT_DOCX_LIMITS, DEFAULT_MAX_LINES } from './limits.ts';
import type { DocxLimits } from './limits.ts';
import {
  attr,
  inspectPackage,
  newBudget,
  openZip,
  readRels,
  relsNameFor,
  resolveTarget,
  saxPart,
} from './opc.ts';
import type { Budget, Entries, Relationship, Zip, ZipEntry } from './opc.ts';
import type { ExtractedDocument, ExtractedLink, TextLine } from './types.ts';
import { safeLinkUrl } from './url.ts';

const WML: ReadonlySet<string> = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main', // ISO "strict" flavour
]);
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const DOC_REL: ReadonlySet<string> = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships',
]);

interface Paragraph {
  text: string;
  bold: boolean;
  /** Points; 0 when the document states none. */
  fontSize: number;
}
type Block = ({ type: 'paragraph' } & Paragraph) | { type: 'table'; rows: Paragraph[][] };

interface StyleInfo {
  bold?: boolean;
  fontSize?: number;
  basedOn?: string;
}
type Styles = Map<string, StyleInfo>;

/** `<w:b/>` is on; `w:val="0"`, "false" or "off" switches it off again. */
const toggle = (tag: SaxesTagNS): boolean => {
  const value = attr(tag, 'val', WML);
  return value === undefined || !['0', 'false', 'off'].includes(value);
};

const halfPoints = (tag: SaxesTagNS): number | undefined => {
  const value = Number(attr(tag, 'val', WML));
  return Number.isFinite(value) && value > 0 && value < 2000 ? value / 2 : undefined;
};

/** Paragraph styles carry the bold and the size of headings; style ids are localized, so they are read, not guessed. */
async function readStyles(zip: Zip, entry: ZipEntry | undefined, budget: Budget): Promise<Styles> {
  const styles: Styles = new Map();
  if (!entry) return styles;
  let current: StyleInfo | null = null;
  let inRunProperties = false;
  let inDefaults = false;
  const defaults: StyleInfo = {};
  await saxPart(zip, entry, budget, {
    open: (tag) => {
      if (!WML.has(tag.uri)) return;
      switch (tag.local) {
        case 'docDefaults':
          inDefaults = true;
          break;
        case 'style': {
          const id = attr(tag, 'styleId', WML);
          current = {};
          if (id !== undefined && styles.size < 2000) styles.set(id, current);
          break;
        }
        case 'basedOn': {
          const base = attr(tag, 'val', WML);
          if (current && base !== undefined) current.basedOn = base;
          break;
        }
        case 'rPr':
          inRunProperties = true;
          break;
        case 'b': {
          const target = inDefaults ? defaults : current;
          if (inRunProperties && target) target.bold = toggle(tag);
          break;
        }
        case 'sz': {
          const target = inDefaults ? defaults : current;
          const size = halfPoints(tag);
          if (inRunProperties && target && size !== undefined) target.fontSize = size;
          break;
        }
        default:
          break;
      }
    },
    close: (tag) => {
      if (!WML.has(tag.uri)) return;
      if (tag.local === 'rPr') inRunProperties = false;
      else if (tag.local === 'style') current = null;
      else if (tag.local === 'docDefaults') inDefaults = false;
    },
  });
  styles.set('', defaults);
  return styles;
}

/** Follows `basedOn` (bounded: style chains may be cyclic in a hostile file) down to the document defaults. */
function resolveStyle(styles: Styles, id: string | undefined): { bold: boolean; fontSize: number } {
  let bold: boolean | undefined;
  let fontSize: number | undefined;
  let next = id;
  for (let depth = 0; depth < 12 && next !== undefined; depth++) {
    const style = styles.get(next);
    if (!style) break;
    bold ??= style.bold;
    fontSize ??= style.fontSize;
    next = style.basedOn;
  }
  const defaults = styles.get('');
  return { bold: bold ?? defaults?.bold ?? false, fontSize: fontSize ?? defaults?.fontSize ?? 0 };
}

interface StoryContext {
  zip: Zip;
  budget: Budget;
  styles: Styles;
  links: Map<string, ExtractedLink>;
}

async function readStory(
  context: StoryContext,
  entry: ZipEntry,
  rels: Map<string, Relationship>,
): Promise<Block[]> {
  const { zip, budget, styles, links } = context;
  const { limits } = budget;
  interface OpenParagraph {
    text: string;
    style: { bold: boolean; fontSize: number };
    inked: number;
    boldInked: number;
    fontSize: number;
  }
  interface OpenTable {
    rows: Paragraph[][];
    row: Paragraph[] | null;
    cell: Paragraph[] | null;
  }
  interface OpenLink {
    url: string | null;
    text: string;
  }
  const blocks: Block[] = [];
  const paragraphs: OpenParagraph[] = [];
  const tables: OpenTable[] = [];
  // w:hyperlink and w:fldSimple elements; a complex field (fldChar begin / separate / end) is `field`.
  const linkStack: OpenLink[] = [];
  let field: OpenLink | null = null;
  let instruction = '';
  let skip = 0; // > 0 while inside a subtree whose text must be ignored
  let inText = false;
  let inInstruction = false;
  let inRun = false;
  let runBold: boolean | undefined;
  let runSize: number | undefined;

  const addLink = (link: OpenLink | null | undefined): void => {
    const url = link?.url == null ? null : safeLinkUrl(link.url);
    if (url === null || links.has(url) || links.size >= limits.maxLinks) return;
    const text = (link?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    links.set(url, { text: text === '' ? url : text, url });
  };
  const fieldUrl = (code: string): string | null => /^\s*HYPERLINK\s+"([^"]+)"/i.exec(code)?.[1] ?? null;
  const countBlock = (): void => {
    if (++budget.blocks > limits.maxBlocks) {
      throw tooLarge('text', `Document has more than ${limits.maxBlocks} blocks`);
    }
  };
  const append = (text: string, visible: boolean): void => {
    const paragraph = paragraphs[paragraphs.length - 1];
    if (!paragraph) return;
    budget.chars += text.length;
    if (budget.chars > limits.maxChars) {
      throw tooLarge('text', `Document has more than ${limits.maxChars} characters`);
    }
    paragraph.text += text;
    if (!visible) return;
    for (const link of linkStack) if (link.text.length < 300) link.text += text;
    if (field && field.text.length < 300) field.text += text;
    const inked = text.replace(/\s+/g, '').length;
    if (inked === 0) return;
    paragraph.inked += inked;
    if (runBold ?? paragraph.style.bold) paragraph.boldInked += inked;
    paragraph.fontSize = Math.max(paragraph.fontSize, runSize ?? paragraph.style.fontSize);
  };
  const closeParagraph = (open: OpenParagraph): void => {
    const text = open.text.replace(/[ \t]+\n/g, '\n').trim();
    const paragraph: Paragraph = {
      text,
      bold: open.inked > 0 && open.boldInked === open.inked,
      fontSize: open.fontSize,
    };
    const table = tables[tables.length - 1];
    if (table?.cell) {
      if (text !== '') table.cell.push(paragraph);
      return;
    }
    if (text === '') return;
    countBlock();
    blocks.push({ type: 'paragraph', ...paragraph });
  };
  const mergeCell = (cell: Paragraph[]): Paragraph => ({
    text: cell.map((paragraph) => paragraph.text).join('\n'),
    bold: cell.length > 0 && cell.every((paragraph) => paragraph.bold),
    fontSize: Math.max(0, ...cell.map((paragraph) => paragraph.fontSize)),
  });

  await saxPart(zip, entry, budget, {
    open: (tag) => {
      if (skip > 0) {
        skip++;
        return;
      }
      if (tag.uri === MC) {
        // mc:AlternateContent holds the same content twice: keep mc:Choice, drop the fallback.
        if (tag.local === 'Fallback') skip = 1;
        return;
      }
      if (!WML.has(tag.uri)) return;
      const paragraph = paragraphs[paragraphs.length - 1];
      const table = tables[tables.length - 1];
      switch (tag.local) {
        case 'p':
          paragraphs.push({
            text: '',
            style: resolveStyle(styles, undefined),
            inked: 0,
            boldInked: 0,
            fontSize: 0,
          });
          break;
        case 'pStyle':
          if (paragraph) paragraph.style = resolveStyle(styles, attr(tag, 'val', WML));
          break;
        case 'r':
          inRun = true;
          runBold = undefined;
          runSize = undefined;
          break;
        case 'b':
          if (inRun) runBold = toggle(tag);
          break;
        case 'sz':
          if (inRun) runSize = halfPoints(tag);
          break;
        case 't':
          inText = true;
          break;
        case 'tab':
        case 'ptab':
          if (inRun) append('\t', false);
          break;
        case 'br':
        case 'cr':
          // Every break is a line of output, so it is counted like a paragraph: one paragraph with a
          // hundred thousand breaks is as large as a hundred thousand paragraphs.
          if (paragraph) countBlock();
          append('\n', false);
          break;
        case 'noBreakHyphen':
          append('-', true);
          break;
        case 'del':
        case 'moveFrom':
        case 'rPrChange':
        case 'pPrChange':
          skip = 1; // tracked deletions and superseded formatting are not part of the document any more
          break;
        case 'instrText':
          inInstruction = true;
          break;
        case 'fldChar': {
          const type = attr(tag, 'fldCharType', WML);
          if (type === 'begin') {
            instruction = '';
            field = null;
          } else if (type === 'separate') {
            field = { url: fieldUrl(instruction), text: '' };
            instruction = '';
          } else if (type === 'end') {
            addLink(field ?? { url: fieldUrl(instruction), text: '' });
            field = null;
            instruction = '';
          }
          break;
        }
        case 'fldSimple':
          linkStack.push({ url: fieldUrl(attr(tag, 'instr', WML) ?? ''), text: '' });
          break;
        case 'hyperlink': {
          const id = attr(tag, 'id', DOC_REL);
          const rel = id === undefined ? undefined : rels.get(id);
          linkStack.push({
            url: rel?.external === true && /\/hyperlink$/.test(rel.type) ? rel.target : null,
            text: '',
          });
          break;
        }
        case 'tbl':
          countBlock();
          tables.push({ rows: [], row: null, cell: null });
          break;
        case 'tr':
          if (table) table.row = [];
          break;
        case 'tc':
          if (table) {
            countBlock();
            table.cell = [];
          }
          break;
        default:
          break;
      }
    },
    close: (tag) => {
      if (skip > 0) {
        skip--;
        return;
      }
      if (!WML.has(tag.uri)) return;
      const table = tables[tables.length - 1];
      switch (tag.local) {
        case 't':
          inText = false;
          break;
        case 'r':
          inRun = false;
          runBold = undefined;
          runSize = undefined;
          break;
        case 'instrText':
          inInstruction = false;
          break;
        case 'hyperlink':
        case 'fldSimple':
          addLink(linkStack.pop());
          break;
        case 'p': {
          const paragraph = paragraphs.pop();
          if (paragraph) closeParagraph(paragraph);
          break;
        }
        case 'tc':
          if (table?.row && table.cell) {
            table.row.push(mergeCell(table.cell));
            table.cell = null;
          }
          break;
        case 'tr':
          if (table?.row) {
            table.rows.push(table.row);
            table.row = null;
          }
          break;
        case 'tbl': {
          const closed = tables.pop();
          if (!closed) break;
          const parent = tables[tables.length - 1];
          if (parent?.cell) {
            // A nested table is flattened into the cell that holds it.
            for (const row of closed.rows) {
              const cells = row.filter((cell) => cell.text !== '');
              if (cells.length > 0)
                parent.cell.push(
                  mergeCell(cells.map((cell) => ({ ...cell, text: cell.text.replace(/\n/g, ' ') }))),
                );
            }
          } else if (closed.rows.some((row) => row.some((cell) => cell.text !== ''))) {
            blocks.push({ type: 'table', rows: closed.rows });
          }
          break;
        }
        default:
          break;
      }
    },
    text: (text) => {
      if (skip > 0) return;
      if (inInstruction) {
        if (instruction.length < 4096) instruction += text;
        return;
      }
      if (inText) append(text, true);
    },
  });
  return blocks;
}

/** A table row of one-line cells is one TAB-joined line; a layout table is read cell by cell. */
function blocksToLines(blocks: Block[], lines: TextLine[], maxLines: number): void {
  const push = (text: string, column: number, source: { bold: boolean; fontSize: number }): void => {
    for (const part of text.split('\n')) {
      const clean = part.trim();
      if (clean === '') continue;
      if (lines.length >= maxLines) {
        throw tooLarge('text', `Document has more than ${maxLines} lines of text`);
      }
      const lineNo = lines.length + 1;
      lines.push({
        text: clean,
        page: 1,
        lineNo,
        x: column,
        y: lineNo,
        fontSize: source.fontSize,
        bold: source.bold,
      });
    }
  };
  for (const block of blocks) {
    if (block.type === 'paragraph') {
      push(block.text, 0, block);
      continue;
    }
    for (const row of block.rows) {
      const cells = row.map((cell, column) => ({ cell, column })).filter(({ cell }) => cell.text !== '');
      const first = cells[0];
      if (!first) continue;
      if (cells.every(({ cell }) => !cell.text.includes('\n'))) {
        push(cells.map(({ cell }) => cell.text).join('\t'), first.column, {
          bold: cells.every(({ cell }) => cell.bold),
          fontSize: Math.max(...cells.map(({ cell }) => cell.fontSize)),
        });
      } else {
        for (const { cell, column } of cells) push(cell.text, column, cell);
      }
    }
  }
}

async function readHeadersOrFooters(
  context: StoryContext,
  entries: Entries,
  mainName: string,
  rels: Map<string, Relationship>,
  kind: 'header' | 'footer',
): Promise<Block[][]> {
  const stories: Block[][] = [];
  const seenParts = new Set<string>();
  const seenTexts = new Set<string>();
  const type = new RegExp(`/${kind}$`);
  for (const rel of rels.values()) {
    if (rel.external || !type.test(rel.type)) continue;
    const name = resolveTarget(mainName, rel.target);
    const entry = name === null ? undefined : entries.get(name);
    if (name === null || entry === undefined || seenParts.has(name)) continue;
    if (seenParts.size >= context.budget.limits.maxHeaderFooterParts) break;
    seenParts.add(name);
    const partRels = await readRels(context.zip, entries.get(relsNameFor(name)), context.budget);
    const blocks = await readStory(context, entry, partRels);
    // First-page, odd and even headers usually repeat the same text.
    const key = JSON.stringify(blocks);
    if (blocks.length > 0 && !seenTexts.has(key)) {
      seenTexts.add(key);
      stories.push(blocks);
    }
  }
  return stories;
}

export async function extractDocx(
  input: Uint8Array,
  limits: DocxLimits = DEFAULT_DOCX_LIMITS,
): Promise<ExtractedDocument> {
  const budget = newBudget(limits);
  const { zip, entries } = await openZip(input, limits);
  try {
    const { mainName, mainEntry } = await inspectPackage(zip, entries, budget);
    const rels = await readRels(zip, entries.get(relsNameFor(mainName)), budget);

    const stylesRel = [...rels.values()].find((rel) => !rel.external && /\/styles$/.test(rel.type));
    const stylesName = stylesRel ? resolveTarget(mainName, stylesRel.target) : null;
    const styles = await readStyles(zip, stylesName === null ? undefined : entries.get(stylesName), budget);

    const context: StoryContext = { zip, budget, styles, links: new Map() };
    const body = await readStory(context, mainEntry, rels);
    const headers = await readHeadersOrFooters(context, entries, mainName, rels, 'header');
    const footers = await readHeadersOrFooters(context, entries, mainName, rels, 'footer');

    const lines: TextLine[] = [];
    const maxLines = limits.maxLines ?? DEFAULT_MAX_LINES;
    for (const blocks of [...headers, body, ...footers]) blocksToLines(blocks, lines, maxLines);
    let images = 0;
    for (const name of entries.keys()) if (/(^|\/)media\/[^/]+$/.test(name)) images++;
    if (lines.length === 0) {
      // Pictures and no text: pages that were pasted in as images, the Word form of a scan.
      throw new ParseFailure(
        'no_text',
        images > 0 ? 'Document contains images but no text' : 'Document contains no text',
        { scanned: images > 0, pageCount: 1, images },
      );
    }
    return {
      kind: 'docx',
      pageCount: 1,
      lines,
      links: [...context.links.values()],
      stats: { chars: budget.chars, items: budget.blocks, images },
    };
  } finally {
    zip.close();
  }
}

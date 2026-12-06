// PDF text extraction with positions and hard limits, on the pdfjs-dist legacy build in plain Node.
// No canvas, no native add-on: only getDocument, streamTextContent and getAnnotations are used.
// Nothing is rendered, no image is decoded, no script or action in the file is run, no URL is fetched.
import { createRequire } from 'node:module';
import { dirname, sep } from 'node:path';

import type * as PdfjsModule from 'pdfjs-dist';

import { corrupt, errorMessage, ParseFailure, ParserSetupError, tooLarge } from './errors.ts';
import { DEFAULT_MAX_LINES, DEFAULT_MIN_PAGE_TEXT_CHARS, DEFAULT_PDF_LIMITS } from './limits.ts';
import type { PdfLimits } from './limits.ts';
import { layoutPage } from './reading-order.ts';
import type { LayoutItem } from './reading-order.ts';
import type { ExtractedDocument, ExtractedLink, TextLine } from './types.ts';
import { safeLinkUrl } from './url.ts';

type Pdfjs = typeof PdfjsModule;
let pdfjsPromise: Promise<Pdfjs> | undefined;

/**
 * Imports the legacy build once per process.
 *  - The default "pdfjs-dist" entry throws on Node 24; legacy/ is the Node build.
 *  - It warns at import time about the absent canvas package (rendering only): muted here.
 *  - In Node pdf.js has no real worker and would import "./pdf.worker.mjs" relative to itself. Handing
 *    it the worker module through globalThis.pdfjsWorker avoids that lookup and survives bundling.
 */
function loadPdfjs(): Promise<Pdfjs> {
  return (pdfjsPromise ??= (async () => {
    /* eslint-disable no-console -- nothing is logged: console.warn is silenced while pdf.js loads */
    const warn = console.warn;
    console.warn = () => {};
    try {
      const [pdfjs, worker] = await Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs'),
        import('pdfjs-dist/legacy/build/pdf.worker.mjs'),
      ]);
      (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
      return pdfjs;
    } catch (error) {
      // Not a fault of the file: the installation is broken (see ParserSetupError).
      throw new ParserSetupError('pdfjs-dist could not be loaded', error);
    } finally {
      console.warn = warn;
    }
    /* eslint-enable no-console */
  })());
}

/**
 * cmaps/ and standard_fonts/ live in the package directory. pdf.js reads them with fs in Node, so
 * they are plain paths with a trailing slash, not file: URLs. In a single-file bundle the package
 * directory does not exist and the caller falls back to system fonts.
 */
function assetDir(): string | null {
  try {
    const packageJson = createRequire(import.meta.url).resolve('pdfjs-dist/package.json');
    return dirname(packageJson).split(sep).join('/') + '/';
  } catch {
    return null;
  }
}

const latin1 = (bytes: Uint8Array): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');

/**
 * Image XObjects are stream objects, so their dictionaries are never inside compressed object
 * streams and stay in clear text even in encrypted files. Counting them is how a scan is told from
 * an empty document, without decoding a single image.
 */
export function countImageXObjects(bytes: Uint8Array): number {
  return countImagesIn(latin1(bytes));
}

function countImagesIn(raw: string): number {
  return (raw.match(/\/Subtype\s*\/Image(?![A-Za-z0-9])/g) ?? []).length;
}

interface PdfTextItem extends LayoutItem {
  font: string;
  /** Rotation of the run in page view space, in degrees; 0 for ordinary horizontal text. */
  angle: number;
  chars: number;
}

interface RawTextItem {
  str?: unknown;
  transform?: unknown;
  width?: unknown;
  fontName?: unknown;
}

interface LinkArea {
  url: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

const isMatrix = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length >= 6 && value.every((entry) => typeof entry === 'number');

export async function extractPdf(
  input: Uint8Array,
  limits: PdfLimits = DEFAULT_PDF_LIMITS,
): Promise<ExtractedDocument> {
  const started = performance.now();
  const checkDeadline = (): void => {
    if (performance.now() - started > limits.deadlineMs) {
      throw new ParseFailure('timeout', `PDF parsing exceeded ${limits.deadlineMs} ms`);
    }
  };
  // Raw-byte signals first: pdf.js takes ownership of (detaches) the buffer it is given.
  const raw = latin1(input);
  const images = countImagesIn(raw);
  // The trailer of an encrypted file names its /Encrypt dictionary in clear text.
  const declaresEncryption = /\/Encrypt(?![A-Za-z0-9])/.test(raw);
  const maxLines = limits.maxLines ?? DEFAULT_MAX_LINES;
  const minPageTextChars = limits.minPageTextChars ?? DEFAULT_MIN_PAGE_TEXT_CHARS;
  const pdfjs = await loadPdfjs();
  const assets = assetDir();

  const task = pdfjs.getDocument({
    data: new Uint8Array(input), // a copy: the caller keeps its bytes
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    ...(assets === null
      ? { useSystemFonts: true }
      : { cMapUrl: assets + 'cmaps/', cMapPacked: true, standardFontDataUrl: assets + 'standard_fonts/' }),
    disableFontFace: true,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    enableXfa: false,
    stopAtErrors: false,
  });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'PasswordException') {
        throw new ParseFailure('password_protected', 'PDF is password protected');
      }
      // Encrypted with a security handler pdf.js does not implement: still a locked file, which the
      // candidate can do something about, and not a damaged one.
      if (declaresEncryption) {
        throw new ParseFailure('password_protected', 'PDF is encrypted', { handler: 'unsupported' });
      }
      throw corrupt('PDF could not be opened', { pdfjs: name.slice(0, 60) });
    }
    const pageCount = doc.numPages;
    if (pageCount > limits.maxPages) {
      throw new ParseFailure('too_many_pages', `PDF has ${pageCount} pages, limit is ${limits.maxPages}`, {
        pageCount,
        limit: 'pages',
      });
    }

    const pages: { horizontal: PdfTextItem[]; rotated: PdfTextItem[]; areas: LinkArea[] }[] = [];
    const charsByFont = new Map<string, number>();
    let items = 0;
    let chars = 0;
    let inked = 0;
    let sparsePages = 0;
    let linkCount = 0;
    for (let pageNo = 1; pageNo <= pageCount; pageNo++) {
      checkDeadline();
      let page;
      try {
        page = await doc.getPage(pageNo);
      } catch {
        throw corrupt('A PDF page could not be loaded', { page: pageNo });
      }
      const viewport = page.getViewport({ scale: 1 });
      const pageItems: PdfTextItem[] = [];
      const inkedBefore = inked;
      const reader = page
        .streamTextContent({ includeMarkedContent: false, disableNormalization: false })
        .getReader();
      try {
        for (;;) {
          const { value, done } = (await reader.read()) as {
            value?: { items?: RawTextItem[] };
            done: boolean;
          };
          if (done) break;
          for (const item of value?.items ?? []) {
            const { str, transform, width, fontName } = item;
            if (typeof str !== 'string' || !isMatrix(transform)) continue;
            items++;
            chars += str.length;
            if (items > limits.maxItems) {
              throw tooLarge('text', `PDF has more than ${limits.maxItems} text items`, { page: pageNo });
            }
            if (chars > limits.maxChars) {
              throw tooLarge('text', `PDF has more than ${limits.maxChars} characters`, { page: pageNo });
            }
            // pdf.js emits '' and ' ' spacer items; spacing is rebuilt from geometry instead.
            if (str.trim() === '') continue;
            // View space: origin top-left, y grows downward, correct for /Rotate pages.
            const m = pdfjs.Util.transform(viewport.transform, transform) as number[];
            const font = typeof fontName === 'string' ? fontName : '';
            const visible = str.replace(/\s+/g, '').length;
            pageItems.push({
              str,
              x: round2(m[4] ?? 0),
              y: round2(m[5] ?? 0),
              w: round2(typeof width === 'number' ? width : 0),
              h: round2(Math.hypot(m[2] ?? 0, m[3] ?? 0)),
              angle: Math.round((Math.atan2(m[1] ?? 0, m[0] ?? 1) * 180) / Math.PI),
              font,
              chars: visible,
            });
            inked += visible;
            charsByFont.set(font, (charsByFont.get(font) ?? 0) + visible);
          }
          checkDeadline();
        }
      } catch (error) {
        await reader.cancel(error).catch(() => undefined);
        if (error instanceof ParseFailure) throw error;
        throw corrupt('A PDF page could not be read', { page: pageNo });
      }

      // Link annotations are read as data (rectangle + target). Their actions are never performed.
      const areas: LinkArea[] = [];
      if (linkCount < limits.maxLinks) {
        try {
          const annotations = (await page.getAnnotations({ intent: 'display' })) as unknown[];
          for (const annotation of annotations) {
            if (linkCount >= limits.maxLinks) break;
            const { subtype, url, rect } = annotation as { subtype?: unknown; url?: unknown; rect?: unknown };
            if (subtype !== 'Link' || typeof url !== 'string' || !Array.isArray(rect)) continue;
            const [rx1, ry1, rx2, ry2] = rect as unknown[];
            if (![rx1, ry1, rx2, ry2].every((value) => typeof value === 'number' && Number.isFinite(value)))
              continue;
            const safe = safeLinkUrl(url);
            if (safe === null) continue;
            const [x1, y1] = viewport.convertToViewportPoint(rx1 as number, ry1 as number) as number[];
            const [x2, y2] = viewport.convertToViewportPoint(rx2 as number, ry2 as number) as number[];
            areas.push({
              url: safe,
              left: Math.min(x1 ?? 0, x2 ?? 0),
              right: Math.max(x1 ?? 0, x2 ?? 0),
              top: Math.min(y1 ?? 0, y2 ?? 0),
              bottom: Math.max(y1 ?? 0, y2 ?? 0),
            });
            linkCount++;
          }
        } catch (error) {
          if (error instanceof ParseFailure) throw error;
          // Damaged annotations do not make the text unreadable.
        }
      }
      page.cleanup();
      if (inked - inkedBefore < minPageTextChars) sparsePages++;
      pages.push({
        horizontal: pageItems.filter((item) => item.angle === 0),
        rotated: pageItems.filter((item) => item.angle !== 0),
        areas,
      });
    }

    if (inked < limits.minTextChars) {
      throw new ParseFailure(
        'no_text',
        images > 0 ? 'PDF contains images but no extractable text' : 'PDF contains no extractable text',
        { pageCount, images, scanned: images > 0, chars: inked },
      );
    }
    // Page images with a few words on them (the stamp of a scanner app, a page number) are still a
    // scan: no page carries a text layer, or the little text there is cannot be the document.
    if (images > 0 && (sparsePages === pageCount || (inked < 2 * minPageTextChars && images >= pageCount))) {
      throw new ParseFailure('no_text', 'PDF pages are images with almost no extractable text', {
        pageCount,
        images,
        scanned: true,
        chars: inked,
      });
    }

    // The font that carries most of the text is the body font; a line set entirely in another one is emphasized.
    let bodyFont = '';
    let bodyChars = -1;
    for (const [font, count] of charsByFont) {
      if (count > bodyChars) {
        bodyFont = font;
        bodyChars = count;
      }
    }
    const emphasized = (runs: LayoutItem[]): boolean =>
      charsByFont.size > 1 && runs.length > 0 && runs.every((run) => run.font !== bodyFont);

    const lines: TextLine[] = [];
    const links = new Map<string, ExtractedLink>();
    const push = (
      page: number,
      text: string,
      x: number,
      y: number,
      fontSize: number,
      bold: boolean,
    ): void => {
      if (lines.length >= maxLines) {
        throw tooLarge('text', `PDF has more than ${maxLines} lines of text`, { page });
      }
      lines.push({
        text,
        page,
        lineNo: lines.length + 1,
        x: round2(x),
        y: round2(y),
        fontSize: round2(fontSize),
        bold,
      });
    };
    pages.forEach((page, index) => {
      checkDeadline();
      for (const line of layoutPage(page.horizontal).lines) {
        push(index + 1, line.text, line.x, line.y, line.h, emphasized(line.items));
      }
      // Rotated runs (watermarks, vertical side labels) come after the laid-out text of their page.
      for (const item of page.rotated) push(index + 1, item.str.trim(), item.x, item.y, item.h, false);
      for (const area of page.areas) {
        if (links.has(area.url)) continue;
        const text = page.horizontal
          .filter((item) => {
            const centerX = item.x + item.w / 2;
            const centerY = item.y - item.h * 0.3;
            return (
              centerX >= area.left - 1 &&
              centerX <= area.right + 1 &&
              centerY >= area.top - 1 &&
              centerY <= area.bottom + 1
            );
          })
          .sort((a, b) => a.y - b.y || a.x - b.x)
          .map((item) => item.str.trim())
          .join(' ')
          .slice(0, 300);
        links.set(area.url, { text: text === '' ? area.url : text, url: area.url });
      }
    });

    return { kind: 'pdf', pageCount, lines, links: [...links.values()], stats: { chars, items, images } };
  } catch (error) {
    if (error instanceof ParseFailure) throw error;
    throw corrupt('PDF could not be read', {
      cause: errorMessage(error)
        .replace(/[^\w .:-]/g, '')
        .slice(0, 80),
    });
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

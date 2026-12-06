// Office Open XML packages: yauzl (central-directory ZIP reader, native zlib, enforces declared sizes)
// streamed into saxes (strict, namespace-aware SAX; no DTD processing). Limits are checked on the ZIP
// metadata before anything is inflated and again while the bytes stream through.
import { TextDecoder } from 'node:util';

import { SaxesParser } from 'saxes';
import type { SaxesTagNS } from 'saxes';
import yauzl from 'yauzl';

import { corrupt, ParseFailure, tooLarge } from './errors.ts';
import type { DocxLimits } from './limits.ts';

export type Zip = yauzl.ZipFile;
export type ZipEntry = yauzl.Entry;
/** Entries by lower-cased name: OPC part names are case-insensitive. */
export type Entries = Map<string, ZipEntry>;

export interface Budget {
  limits: DocxLimits;
  started: number;
  bytes: number;
  parts: number;
  chars: number;
  blocks: number;
}

export const newBudget = (limits: DocxLimits): Budget => ({
  limits,
  started: performance.now(),
  bytes: 0,
  parts: 0,
  chars: 0,
  blocks: 0,
});

export const MAIN_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml',
]);

export async function openZip(
  bytes: Uint8Array,
  limits: DocxLimits,
): Promise<{ zip: Zip; entries: Entries }> {
  const buffer = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let zip: Zip;
  try {
    zip = await yauzl.fromBufferPromise(buffer, {
      lazyEntries: true,
      validateEntrySizes: true,
      strictFileNames: false,
      decodeStrings: true,
    });
  } catch {
    throw corrupt('Not a readable ZIP archive');
  }
  // entryCount comes from the end-of-central-directory record: nothing has been read yet.
  if (zip.entryCount > limits.maxEntries) {
    throw tooLarge('archive', `ZIP has ${zip.entryCount} entries, limit is ${limits.maxEntries}`, {
      entries: zip.entryCount,
    });
  }
  const entries: Entries = new Map();
  try {
    for await (const entry of zip.eachEntry()) {
      const key = entry.fileName.toLowerCase();
      if (entries.has(key)) throw corrupt('ZIP has two entries with the same name');
      entries.set(key, entry);
    }
  } catch (error) {
    if (error instanceof ParseFailure) throw error;
    throw corrupt('ZIP central directory is damaged');
  }
  return { zip, entries };
}

/** The limits that can be judged from the central directory alone: nothing is inflated. */
export function checkDeclaredSize(entry: ZipEntry, limits: DocxLimits): void {
  const declared = entry.uncompressedSize;
  if (declared > limits.maxPartBytes) {
    throw tooLarge('archive', `A ZIP entry declares ${declared} bytes, limit is ${limits.maxPartBytes}`, {
      declared,
    });
  }
  if (declared > limits.ratioFloorBytes && declared > entry.compressedSize * limits.maxRatio) {
    throw tooLarge('archive', `A ZIP entry declares a compression ratio above ${limits.maxRatio}:1`, {
      declared,
      compressed: entry.compressedSize,
    });
  }
}

/** A sink returns true to stop reading the part early. */
type Sink = (text: string) => boolean | void;

/** Stream one part through `sink`, enforcing the size, total and ratio limits before and while inflating. */
async function readPart(zip: Zip, entry: ZipEntry, budget: Budget, sink: Sink): Promise<void> {
  const { limits } = budget;
  if (entry.isEncrypted()) throw new ParseFailure('password_protected', 'A ZIP entry is encrypted');
  if (!entry.canDecodeFileData()) {
    throw corrupt('A ZIP entry uses an unsupported compression method', { method: entry.compressionMethod });
  }
  checkDeclaredSize(entry, limits);
  if (budget.bytes + entry.uncompressedSize > limits.maxTotalBytes) {
    throw tooLarge('archive', `Parts exceed ${limits.maxTotalBytes} bytes in total`);
  }
  let stream;
  try {
    stream = await zip.openReadStreamPromise(entry);
  } catch {
    throw corrupt('A ZIP entry cannot be read');
  }
  let decoder: TextDecoder | undefined;
  let seen = 0;
  budget.parts++;
  try {
    // yauzl additionally fails as soon as more than the declared number of bytes appear.
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      seen += chunk.length;
      budget.bytes += chunk.length;
      if (seen > limits.maxPartBytes) {
        throw tooLarge('archive', `A part inflates beyond ${limits.maxPartBytes} bytes`);
      }
      if (budget.bytes > limits.maxTotalBytes) {
        throw tooLarge('archive', `Parts exceed ${limits.maxTotalBytes} bytes in total`);
      }
      if (seen > limits.ratioFloorBytes && seen > entry.compressedSize * limits.maxRatio) {
        throw tooLarge('archive', `A part exceeds a compression ratio of ${limits.maxRatio}:1`);
      }
      if (performance.now() - budget.started > limits.deadlineMs) {
        throw new ParseFailure('timeout', `DOCX parsing exceeded ${limits.deadlineMs} ms`);
      }
      // OPC allows UTF-8 and UTF-16 only; pick by byte-order mark.
      decoder ??= new TextDecoder(
        chunk[0] === 0xff && chunk[1] === 0xfe
          ? 'utf-16le'
          : chunk[0] === 0xfe && chunk[1] === 0xff
            ? 'utf-16be'
            : 'utf-8',
        { fatal: true },
      );
      if (sink(decoder.decode(chunk, { stream: true })) === true) return;
    }
    if (decoder) sink(decoder.decode());
  } catch (error) {
    if (error instanceof ParseFailure) throw error;
    // Size field lied ("too many bytes in the stream"), zlib error, invalid UTF-8, or malformed XML.
    throw corrupt('A document part is damaged or not well-formed XML');
  } finally {
    stream.destroy();
  }
}

export interface SaxHandlers {
  /** Return true to stop reading the part. */
  open?: (tag: SaxesTagNS) => boolean | void;
  close?: (tag: SaxesTagNS) => void;
  text?: (text: string) => void;
}

/**
 * Strict SAX parse of one part. A DOCTYPE is refused outright (OPC forbids DTDs), so no entity can
 * ever be defined: billion-laughs and external-entity tricks all end here.
 */
export async function saxPart(zip: Zip, entry: ZipEntry, budget: Budget, on: SaxHandlers): Promise<void> {
  const parser = new SaxesParser({ xmlns: true, position: false });
  let depth = 0;
  let stopped = false;
  parser.on('doctype', () => {
    throw corrupt('A document part contains a DOCTYPE declaration', { doctype: true });
  });
  parser.on('opentag', (tag) => {
    if (stopped) return;
    if (++depth > budget.limits.maxDepth) {
      throw tooLarge('text', `XML nests deeper than ${budget.limits.maxDepth} elements`);
    }
    if (on.open?.(tag) === true) stopped = true;
  });
  parser.on('closetag', (tag) => {
    if (stopped) return;
    depth--;
    on.close?.(tag);
  });
  const onText = on.text;
  if (onText) {
    const text = (value: string): void => {
      if (!stopped) onText(value);
    };
    parser.on('text', text);
    parser.on('cdata', text);
  }
  // No 'error' handler: saxes then throws from write(), which readPart turns into `corrupt`.
  await readPart(zip, entry, budget, (text) => {
    parser.write(text);
    return stopped;
  });
  if (stopped) return;
  try {
    parser.close();
  } catch (error) {
    if (error instanceof ParseFailure) throw error;
    throw corrupt('A document part is not well-formed XML');
  }
}

/** Reads a part only up to its root element: enough to refuse a DOCTYPE without inflating the rest. */
export function probeProlog(zip: Zip, entry: ZipEntry, budget: Budget): Promise<void> {
  return saxPart(zip, entry, budget, { open: () => true });
}

export function attr(tag: SaxesTagNS, local: string, uris?: ReadonlySet<string>): string | undefined {
  for (const attribute of Object.values(tag.attributes)) {
    if (attribute.local === local && (!uris || uris.has(attribute.uri) || attribute.uri === '')) {
      return attribute.value;
    }
  }
  return undefined;
}

export interface Relationship {
  type: string;
  target: string;
  external: boolean;
}

export async function readRels(
  zip: Zip,
  entry: ZipEntry | undefined,
  budget: Budget,
): Promise<Map<string, Relationship>> {
  const rels = new Map<string, Relationship>();
  if (!entry) return rels;
  await saxPart(zip, entry, budget, {
    open: (tag) => {
      if (tag.local !== 'Relationship') return;
      const id = attr(tag, 'Id');
      const type = attr(tag, 'Type');
      const target = attr(tag, 'Target');
      if (id !== undefined && type !== undefined && target !== undefined) {
        rels.set(id, { type, target, external: attr(tag, 'TargetMode') === 'External' });
      }
    },
  });
  return rels;
}

/** Resolve a relationship target against the directory of the source part; returns a lower-case ZIP entry name. */
export function resolveTarget(sourcePart: string, target: string): string | null {
  const stack = target.startsWith('/') ? [] : sourcePart.split('/').slice(0, -1);
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else stack.push(segment);
  }
  return stack.join('/').toLowerCase();
}

/** The relationships part that belongs to a part: `word/document.xml` -> `word/_rels/document.xml.rels`. */
export const relsNameFor = (partName: string): string => partName.replace(/([^/]+)$/, '_rels/$1.rels');

export interface PackageInfo {
  /** Lower-cased entry name of the main document part. */
  mainName: string;
  mainEntry: ZipEntry;
}

/**
 * Macro check and main-part lookup, shared by the structural scan and the extractor.
 * Macros are found by entry name as well as by content type, which catches a .docm renamed to .docx.
 */
export async function inspectPackage(zip: Zip, entries: Entries, budget: Budget): Promise<PackageInfo> {
  for (const name of entries.keys()) {
    if (/(^|\/)vbaproject\.bin$/.test(name) || /(^|\/)vbadata\.xml$/.test(name)) {
      throw new ParseFailure('macro_enabled', 'Document contains a VBA macro project');
    }
  }

  const typesEntry = entries.get('[content_types].xml');
  if (!typesEntry) {
    throw new ParseFailure('not_a_docx', 'ZIP archive is not an Office Open XML package');
  }
  const overrides = new Map<string, string>();
  const defaults = new Map<string, string>();
  await saxPart(zip, typesEntry, budget, {
    open: (tag) => {
      const type = attr(tag, 'ContentType')?.toLowerCase();
      if (type === undefined) return;
      if (tag.local === 'Override') {
        const part = attr(tag, 'PartName');
        if (part !== undefined) overrides.set(part.replace(/^\//, '').toLowerCase(), type);
      } else if (tag.local === 'Default') {
        const extension = attr(tag, 'Extension');
        if (extension !== undefined) defaults.set(extension.toLowerCase(), type);
      }
    },
  });
  const allTypes = [...overrides.values(), ...defaults.values()];
  if (
    allTypes.some((type) => type.includes('macroenabled') || type === 'application/vnd.ms-office.vbaproject')
  ) {
    throw new ParseFailure('macro_enabled', 'Document is macro-enabled');
  }

  const rootRels = await readRels(zip, entries.get('_rels/.rels'), budget);
  const office = [...rootRels.values()].find((rel) => /\/officeDocument$/.test(rel.type) && !rel.external);
  const mainName = office ? resolveTarget('', office.target) : null;
  const mainEntry = mainName === null ? undefined : entries.get(mainName);
  const mainType =
    mainName === null
      ? undefined
      : (overrides.get(mainName) ?? defaults.get(mainName.split('.').pop() ?? ''));
  if (mainName === null || mainEntry === undefined || mainType === undefined) {
    throw new ParseFailure('not_a_docx', 'Package has no main document part');
  }
  if (!MAIN_CONTENT_TYPES.has(mainType)) {
    throw new ParseFailure('not_a_docx', 'Package is not a Word document');
  }
  return { mainName, mainEntry };
}

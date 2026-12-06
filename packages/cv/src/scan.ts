// Built-in structural scanner. It runs in the worker process on quarantined bytes BEFORE the file is
// parsed: cheap, bounded checks on the container that never interpret the content.
import type { CvRejectReason } from '@jaa/contracts';

import { ParseFailure } from './errors';
import type { CvLimits } from './limits';
import { DEFAULT_LIMITS } from './limits';
import { checkDeclaredSize, inspectPackage, newBudget, openZip, probeProlog, readRels } from './opc';
import { toOutcome } from './outcome';
import type { SniffedFileType } from './sniff';
import { isEncryptedOfficeFile, sniffFileType } from './sniff';

export const SCAN_FLAGS = [
  /** PDF: a /JavaScript or /JS entry. */
  'pdf_javascript',
  /** PDF: a /Launch action (starts a program in a desktop viewer). */
  'pdf_launch_action',
  /** PDF: an embedded file attachment. */
  'pdf_embedded_file',
  /** PDF: an action that runs when the document is opened. */
  'pdf_open_action',
  /** PDF: an /Encrypt dictionary (a user password makes the parser report `encrypted`). */
  'pdf_encrypted',
  /** DOCX: a relationship to something outside the package that is not a hyperlink (remote template, linked image). */
  'docx_external_relationship',
] as const;
export type ScanFlag = (typeof SCAN_FLAGS)[number];

/** A stable machine code for logs and tests; never content of the file. */
export type ScanRejectDetail =
  | 'type_mismatch'
  | 'file_size'
  | 'pdf_no_eof'
  | 'pdf_no_xref'
  | 'pdf_no_objects'
  | 'pdf_object_count'
  | 'ole_encrypted'
  | 'ole_legacy'
  | 'zip_limits'
  | 'zip_damaged'
  | 'xml_doctype'
  | 'xml_malformed'
  | 'macro'
  | 'not_word'
  | 'scan_timeout'
  | 'scan_failed';

/**
 * `ok` means "safe to hand to the isolated parser". Flags are advisory: the parser executes nothing
 * and fetches nothing, so a flagged file is still only read as text; the caller decides whether a
 * flag is worth refusing the file as `suspicious_content`.
 */
export type ScanResult =
  | { status: 'ok'; type: 'pdf' | 'docx'; flags: ScanFlag[] }
  | { status: 'rejected'; reason: CvRejectReason; detail: ScanRejectDetail };

const reject = (reason: CvRejectReason, detail: ScanRejectDetail): ScanResult => ({
  status: 'rejected',
  reason,
  detail,
});

const TAIL_BYTES = 2048;
const NAME_END = '(?![A-Za-z0-9])';

function scanPdf(bytes: Uint8Array, limits: CvLimits): ScanResult {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Every PDF writer ends the file with the cross-reference pointer and the end marker, so a file
  // that was cut off in transit has neither.
  const tail = buffer.subarray(Math.max(0, buffer.length - TAIL_BYTES)).toString('latin1');
  if (!tail.includes('%%EOF')) return reject('corrupt', 'pdf_no_eof');
  if (!tail.includes('startxref')) return reject('corrupt', 'pdf_no_xref');

  const raw = buffer.toString('latin1');
  let objects = 0;
  for (const _match of raw.matchAll(/\b\d{1,10}\s+\d{1,5}\s+obj\b/g)) {
    if (++objects > limits.pdf.maxObjects) return reject('limits_exceeded', 'pdf_object_count');
  }
  if (objects === 0) return reject('corrupt', 'pdf_no_objects');

  // Names may be written with #xx escapes (/J#61vaScript) to dodge exactly this kind of check.
  const text = raw.includes('#')
    ? raw.replace(/#([0-9A-Fa-f]{2})/g, (_whole, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      )
    : raw;
  const has = (name: string): boolean => new RegExp(`/${name}${NAME_END}`).test(text);
  const flags: ScanFlag[] = [];
  if (has('JavaScript') || has('JS')) flags.push('pdf_javascript');
  if (has('Launch')) flags.push('pdf_launch_action');
  if (has('EmbeddedFiles?')) flags.push('pdf_embedded_file');
  if (has('OpenAction')) flags.push('pdf_open_action');
  if (has('Encrypt')) flags.push('pdf_encrypted');
  return { status: 'ok', type: 'pdf', flags };
}

async function scanDocx(bytes: Uint8Array, limits: CvLimits): Promise<ScanResult> {
  const budget = newBudget(limits.docx);
  const { zip, entries } = await openZip(bytes, limits.docx);
  try {
    // Central directory only: entry sizes, the archive total and the compression ratios.
    let declaredTotal = 0;
    for (const entry of entries.values()) {
      checkDeclaredSize(entry, limits.docx);
      declaredTotal += entry.uncompressedSize;
      if (declaredTotal > limits.docx.maxArchiveBytes) return reject('limits_exceeded', 'zip_limits');
    }
    // Macros, [Content_Types].xml, the package relationships and the main document part.
    await inspectPackage(zip, entries, budget);

    const flags: ScanFlag[] = [];
    for (const [name, entry] of entries) {
      if (name.endsWith('.rels')) {
        const rels = await readRels(zip, entry, budget);
        const external = [...rels.values()].some((rel) => rel.external && !/\/hyperlink$/.test(rel.type));
        if (external && !flags.includes('docx_external_relationship'))
          flags.push('docx_external_relationship');
      } else if (name.endsWith('.xml')) {
        // Up to the root element only: a DOCTYPE can only come before it.
        await probeProlog(zip, entry, budget);
      }
    }
    return { status: 'ok', type: 'docx', flags };
  } finally {
    zip.close();
  }
}

function fromFailure(failure: ParseFailure): ScanResult {
  switch (failure.code) {
    case 'macro_enabled':
      return reject('macro_enabled', 'macro');
    case 'not_a_docx':
    case 'unsupported_type':
    case 'legacy_ole_document':
      return reject('unrecognized_type', 'not_word');
    case 'password_protected':
      return reject('encrypted', 'ole_encrypted');
    case 'too_large':
    case 'too_many_pages':
      return reject('limits_exceeded', 'zip_limits');
    case 'timeout':
      return reject('limits_exceeded', 'scan_timeout');
    case 'corrupt': {
      const outcome = toOutcome(failure);
      return outcome.status === 'rejected'
        ? reject(outcome.reason, 'xml_doctype')
        : reject('corrupt', failure.message.includes('ZIP') ? 'zip_damaged' : 'xml_malformed');
    }
    case 'no_text':
    case 'internal':
      return reject('corrupt', 'scan_failed');
  }
}

/**
 * Checks the container of an upload without interpreting its content.
 *
 * `type` is what `sniffFileType` said at upload time; the bytes are sniffed again and must agree.
 *
 * PDF: size, header, `%%EOF` and `startxref` near the end, a sane number of objects; flags for
 * JavaScript, launch actions, embedded files, open actions and encryption.
 * DOCX: ZIP limits from the central directory (entry count, entry size, archive total, compression
 * ratio), a Word main part, no macros (by entry name and by content type), no DOCTYPE in any XML
 * part; a flag for external relationships other than hyperlinks.
 * OLE: refused, as `encrypted` when it wraps a password-protected Office file.
 */
export async function structuralScan(
  bytes: Uint8Array,
  type: SniffedFileType,
  limits: CvLimits = DEFAULT_LIMITS,
): Promise<ScanResult> {
  if (bytes.byteLength > limits.maxFileBytes) return reject('too_large', 'file_size');
  const sniffed = sniffFileType(bytes);
  if (sniffed !== type) return reject('unrecognized_type', 'type_mismatch');
  switch (sniffed) {
    case 'unknown':
      return reject('unrecognized_type', 'type_mismatch');
    case 'ole':
      return isEncryptedOfficeFile(bytes)
        ? reject('encrypted', 'ole_encrypted')
        : reject('unrecognized_type', 'ole_legacy');
    case 'pdf':
      return scanPdf(bytes, limits);
    case 'docx':
      try {
        return await scanDocx(bytes, limits);
      } catch (error) {
        if (error instanceof ParseFailure) return fromFailure(error);
        return reject('corrupt', 'scan_failed');
      }
  }
}

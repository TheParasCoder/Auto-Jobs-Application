// Single entry point of the parser: check the size, sniff the magic bytes, dispatch.
// Meant to run inside the isolated child (see host.ts); it throws ParseFailure for every refusal.
import { extractDocx } from './docx.ts';
import { ParseFailure, tooLarge } from './errors.ts';
import { DEFAULT_LIMITS } from './limits.ts';
import type { CvLimits } from './limits.ts';
import { extractPdf } from './pdf.ts';
import { isEncryptedOfficeFile, isZip, sniffFileType } from './sniff.ts';
import type { ExtractedDocument } from './types.ts';

export async function parseCv(
  bytes: Uint8Array,
  limits: CvLimits = DEFAULT_LIMITS,
): Promise<ExtractedDocument> {
  if (bytes.byteLength > limits.maxFileBytes) {
    throw tooLarge('file_size', `File has ${bytes.byteLength} bytes, limit is ${limits.maxFileBytes}`);
  }
  const type = sniffFileType(bytes);
  if (type === 'pdf') return extractPdf(bytes, limits.pdf);
  if (type === 'ole') {
    // A compound file is never parsed, only told apart: locked Office document or legacy .doc.
    throw isEncryptedOfficeFile(bytes)
      ? new ParseFailure('password_protected', 'Document is a password-protected Office file')
      : new ParseFailure('legacy_ole_document', 'Legacy binary Office files are not supported');
  }
  // Any ZIP goes to the package reader, which says precisely why it is not a Word document.
  if (type === 'docx' || isZip(bytes)) return extractDocx(bytes, limits.docx);
  throw new ParseFailure('unsupported_type', 'File is neither a PDF nor a DOCX');
}

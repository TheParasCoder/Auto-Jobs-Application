// File-type sniffing by magic bytes. The file name and the client-supplied media type are never trusted.

export const SNIFFED_FILE_TYPES = ['pdf', 'docx', 'ole', 'unknown'] as const;
/**
 * - `pdf`: "%PDF-1.x" / "%PDF-2.x" at offset 0.
 * - `docx`: a ZIP that starts with a local file header and names `[Content_Types].xml` and a `word/`
 *   part. Whether it really is a Word document is decided by the structural scan.
 * - `ole`: a Compound File (legacy .doc, or the wrapper of a password-protected Office file). It is
 *   classified, never parsed.
 * - `unknown`: everything else, including ZIPs that are not Word packages (xlsx, jar, epub).
 */
export type SniffedFileType = (typeof SNIFFED_FILE_TYPES)[number];

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean =>
  bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"
const ZIP_LOCAL = [0x50, 0x4b, 0x03, 0x04]; // "PK\x03\x04": first local file header
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]; // Compound File Binary

const view = (bytes: Uint8Array): Buffer => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** True for the magic bytes of a ZIP archive with at least one entry (an empty or spanned archive is not one). */
export const isZip = (bytes: Uint8Array): boolean => startsWith(bytes, ZIP_LOCAL);

/**
 * Offset 0 only: PDF readers accept up to 1024 bytes of leading junk, which is what polyglot files
 * rely on, so it is refused here.
 */
export function sniffFileType(bytes: Uint8Array): SniffedFileType {
  if (startsWith(bytes, PDF)) {
    const major = bytes[5];
    const minor = bytes[7];
    const versioned =
      (major === 0x31 || major === 0x32) &&
      bytes[6] === 0x2e &&
      minor !== undefined &&
      minor >= 0x30 &&
      minor <= 0x39;
    return versioned ? 'pdf' : 'unknown';
  }
  if (isZip(bytes)) {
    // ZIP stores entry names uncompressed (local headers and central directory).
    const buffer = view(bytes);
    return buffer.includes('[Content_Types].xml', 0, 'latin1') && buffer.includes('word/', 0, 'latin1')
      ? 'docx'
      : 'unknown';
  }
  if (startsWith(bytes, OLE)) return 'ole';
  return 'unknown';
}

// UTF-16LE directory-entry names inside a Compound File.
const OLE_ENCRYPTED_PACKAGE = Buffer.from('EncryptedPackage', 'utf16le');
const OLE_ENCRYPTION_INFO = Buffer.from('EncryptionInfo', 'utf16le');

/** A password-protected .docx is an OLE file holding these two streams; anything else is a legacy binary document. */
export function isEncryptedOfficeFile(bytes: Uint8Array): boolean {
  if (!startsWith(bytes, OLE)) return false;
  const buffer = view(bytes);
  return buffer.includes(OLE_ENCRYPTED_PACKAGE) && buffer.includes(OLE_ENCRYPTION_INFO);
}

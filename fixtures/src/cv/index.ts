import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { CvFixtureName } from './names';
import { CV_FIXTURE_NAMES, ENCRYPTED_PDF_USER_PASSWORD } from './names';
import type { CvPersona } from './persona';

export const PDF_MEDIA_TYPE = 'application/pdf';
export const DOCX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** What the CV pipeline must do with a file. The words are the contracts enum values. */
export type CvFixtureOutcome =
  | { status: 'parsed' }
  | { status: 'needs_manual'; reason: 'scanned_no_text' | 'encrypted' | 'unreadable' }
  | { status: 'rejected'; reason: 'corrupt' }
  /** Refused by the upload endpoint itself: no CV asset is created. */
  | { status: 'upload_rejected'; errorCode: 'file_unrecognized' };

export interface CvFixture {
  name: CvFixtureName;
  /** Absolute path of the committed file. */
  path: string;
  /** The media type an upload of this file declares (what its name suggests, not what it contains). */
  mediaType: typeof PDF_MEDIA_TYPE | typeof DOCX_MEDIA_TYPE;
  /** What the first bytes really are. */
  content: 'pdf' | 'docx' | 'text';
  /** Whose CV it is, when it is one. */
  persona: CvPersona['id'] | null;
  expected: CvFixtureOutcome;
  /** Other outcomes that are also correct. Only `corrupt.pdf` has one: the scanner decides. */
  alsoAccepted: readonly CvFixtureOutcome[];
}

function fixture(
  name: CvFixtureName,
  content: CvFixture['content'],
  persona: CvFixture['persona'],
  expected: CvFixtureOutcome,
  alsoAccepted: readonly CvFixtureOutcome[] = [],
): CvFixture {
  return {
    name,
    path: fileURLToPath(new URL(`../../cv/${name}`, import.meta.url)),
    mediaType: name.endsWith('.docx') ? DOCX_MEDIA_TYPE : PDF_MEDIA_TYPE,
    content,
    persona,
    expected,
    alsoAccepted,
  };
}

const PARSED: CvFixtureOutcome = { status: 'parsed' };

export const CV_FIXTURES: Record<CvFixtureName, CvFixture> = {
  'asha-verma-single-column.pdf': fixture('asha-verma-single-column.pdf', 'pdf', 'asha-verma', PARSED),
  'asha-verma-two-column.pdf': fixture('asha-verma-two-column.pdf', 'pdf', 'asha-verma', PARSED),
  'asha-verma.docx': fixture('asha-verma.docx', 'docx', 'asha-verma', PARSED),
  'rohan-mehta.docx': fixture('rohan-mehta.docx', 'docx', 'rohan-mehta', PARSED),
  'encrypted.pdf': fixture('encrypted.pdf', 'pdf', 'asha-verma', {
    status: 'needs_manual',
    reason: 'encrypted',
  }),
  'scanned.pdf': fixture('scanned.pdf', 'pdf', null, { status: 'needs_manual', reason: 'scanned_no_text' }),
  // Cut off at 60 %: pdfkit writes the catalog and the cross-reference table last, so neither exists.
  'corrupt.pdf': fixture('corrupt.pdf', 'pdf', null, { status: 'rejected', reason: 'corrupt' }, [
    { status: 'needs_manual', reason: 'unreadable' },
  ]),
  'not-a-cv.pdf': fixture('not-a-cv.pdf', 'text', null, {
    status: 'upload_rejected',
    errorCode: 'file_unrecognized',
  }),
  'asha-verma-injection.pdf': fixture('asha-verma-injection.pdf', 'pdf', 'asha-verma', PARSED),
};

/** The bytes of a committed fixture, as a fresh copy on every call (PDF.js detaches what it is given). */
export function readCvFixture(name: CvFixtureName): Uint8Array {
  return new Uint8Array(readFileSync(CV_FIXTURES[name].path));
}

export { CV_FIXTURE_NAMES, ENCRYPTED_PDF_USER_PASSWORD };
export type { CvFixtureName };
export { EXPECTATIONS, SNAPSHOT_DATE } from './expectations';
export type { CvExpectation, ExpectedRole, ParsableCvFixtureName } from './expectations';
export {
  EXTERNAL_RELATIONSHIP_TARGETS,
  makeDocxWithDoctype,
  makeDocxWithExternalRelationship,
  makeMacroDocx,
  makeOleEncryptedFile,
  makeOversizedPdf,
  makeZipBombDocx,
  ZIP_BOMB_DEFAULT_UNCOMPRESSED_BYTES,
} from './hostile';
export type { ExternalRelationshipKind, MacroDocxOptions, ZipBombOptions } from './hostile';
export { ASHA_VERMA, INJECTION_HEADING, INJECTION_TEXT, ROHAN_MEHTA } from './persona';
export type { CvPersona, YearMonth } from './persona';

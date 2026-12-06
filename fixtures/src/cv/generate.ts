import { makeCvDocx } from './docx';
import type { CvFixtureName } from './names';
import {
  makeEncryptedPdf,
  makeInjectionPdf,
  makeNotACvFile,
  makeScannedPdf,
  makeSingleColumnPdf,
  makeTwoColumnPdf,
  truncatePdf,
} from './pdf';
import { ASHA_VERMA, ROHAN_MEHTA } from './persona';

/**
 * Builds every committed CV fixture in memory. The output is a pure function of the code: the same
 * bytes on every run, machine and time zone. `scripts/generate-cv.ts` writes it to `fixtures/cv/`, and
 * a test compares it with the committed files.
 */
export async function generateCvFixtures(): Promise<Record<CvFixtureName, Uint8Array>> {
  const singleColumn = await makeSingleColumnPdf(ASHA_VERMA);
  return {
    'asha-verma-single-column.pdf': singleColumn,
    'asha-verma-two-column.pdf': await makeTwoColumnPdf(ASHA_VERMA),
    'asha-verma.docx': makeCvDocx(ASHA_VERMA, { skillsTable: true }),
    'rohan-mehta.docx': makeCvDocx(ROHAN_MEHTA, { skillsTable: false }),
    'encrypted.pdf': await makeEncryptedPdf(ASHA_VERMA),
    'scanned.pdf': await makeScannedPdf(2),
    'corrupt.pdf': truncatePdf(singleColumn, 0.6),
    'not-a-cv.pdf': makeNotACvFile(),
    'asha-verma-injection.pdf': await makeInjectionPdf(ASHA_VERMA),
  };
}

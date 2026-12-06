/** The files committed under `fixtures/cv/`, in the order of the table in the fixtures spec. */
export const CV_FIXTURE_NAMES = [
  'asha-verma-single-column.pdf',
  'asha-verma-two-column.pdf',
  'asha-verma.docx',
  'rohan-mehta.docx',
  'encrypted.pdf',
  'scanned.pdf',
  'corrupt.pdf',
  'not-a-cv.pdf',
  'asha-verma-injection.pdf',
] as const;

export type CvFixtureName = (typeof CV_FIXTURE_NAMES)[number];

/** The password that opens `encrypted.pdf`. Parsers never get it: the file must end as `needs_manual / encrypted`. */
export const ENCRYPTED_PDF_USER_PASSWORD = 'open-sesame';

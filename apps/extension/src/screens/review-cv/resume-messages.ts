// What to tell the candidate about an uploaded file, and what they can do next. The server sends its
// own `actionable.message`; the texts here cover every reject and manual reason when it is empty.
import type { Resume } from '@jaa/contracts';
import type { CvAssetStatus } from '@jaa/contracts/enums';
import type { Tone } from '../../components';

/** Upload limit shown before a file is chosen (the server enforces its own configured limit). */
export const MAX_CV_BYTES = 10 * 1024 * 1024;
export const ACCEPTED_EXTENSIONS = ['.pdf', '.docx'] as const;
export const ACCEPT_ATTRIBUTE =
  '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** Name of the single file part of the upload. */
export const UPLOAD_FIELD = 'file';

/** How often the list is re-read while a file is still being checked. Tests shorten it. */
export const timing = { pollMs: 2000 };

export const PROCESSING_STATUSES: readonly CvAssetStatus[] = ['quarantined', 'scanning', 'parsing'];

export function isProcessing(status: CvAssetStatus): boolean {
  return PROCESSING_STATUSES.includes(status);
}

export const STATUS_LABELS: Readonly<Record<CvAssetStatus, { label: string; tone: Tone }>> = {
  quarantined: { label: 'Waiting to be checked', tone: 'info' },
  scanning: { label: 'Checking the file', tone: 'info' },
  parsing: { label: 'Reading your CV', tone: 'info' },
  parsed: { label: 'Read', tone: 'success' },
  needs_manual: { label: 'Could not be read', tone: 'warning' },
  rejected: { label: 'Not accepted', tone: 'danger' },
  failed: { label: 'Something went wrong', tone: 'danger' },
};

const MANUAL = 'Upload a text-based file or finish manually.';

/** Keyed by `statusReason` (CvRejectReason or CvManualReason). */
export const REASON_MESSAGES: Readonly<Record<string, string>> = {
  unrecognized_type: 'This is not a PDF or DOCX file we can read. Upload your CV as a PDF or DOCX file.',
  too_large: 'This file is larger than the upload limit. Upload a smaller PDF or DOCX file.',
  corrupt: `This file is damaged and could not be opened. Export it again from your editor and upload the new copy. ${MANUAL}`,
  encrypted: `This file is password-protected, so it cannot be read. ${MANUAL}`,
  macro_enabled:
    'This file contains macros, which are not accepted. Save it as a plain DOCX or a PDF and upload it again.',
  suspicious_content:
    'This file contains content that is not accepted for safety reasons. Export a clean PDF or DOCX and upload that.',
  limits_exceeded:
    'This file has too many pages or is too complex to read. Upload a shorter, text-based version.',
  scanned_no_text: `This looks like a scan or a picture: no text could be read from it. ${MANUAL}`,
  unreadable: `The text in this file could not be read reliably. ${MANUAL}`,
};

const STATUS_FALLBACK: Readonly<Record<CvAssetStatus, string>> = {
  quarantined: 'Your file is waiting for its safety check. This page updates by itself.',
  scanning: 'Your file is being checked. This page updates by itself.',
  parsing: 'Your CV is being read. This page updates by itself.',
  parsed: '',
  needs_manual: `No usable text could be read from this file. ${MANUAL}`,
  rejected: 'This file was not accepted. Upload your CV as a text-based PDF or DOCX file.',
  failed: 'Something went wrong while reading this file. Try reading it again, or upload it again.',
};

/** The server's own words when it sent some, otherwise the text for the reason, otherwise for the status. */
export function resumeMessage(resume: Pick<Resume, 'status' | 'statusReason' | 'actionable'>): string {
  const fromServer = resume.actionable.message.trim();
  if (fromServer !== '') return fromServer;
  if (resume.status === 'rejected' || resume.status === 'needs_manual' || resume.status === 'failed') {
    const known = resume.statusReason === null ? undefined : REASON_MESSAGES[resume.statusReason];
    if (known !== undefined) return known;
  }
  return STATUS_FALLBACK[resume.status];
}

/** Checks a chosen file before any byte is sent. Returns a message, or null when it may be uploaded. */
export function checkFileBeforeUpload(
  file: { name: string; size: number },
  maxBytes = MAX_CV_BYTES,
): string | null {
  const name = file.name.toLowerCase();
  if (!ACCEPTED_EXTENSIONS.some((extension) => name.endsWith(extension))) {
    return 'Only PDF and DOCX files can be uploaded. Save your CV as a PDF or DOCX file and choose that.';
  }
  if (file.size === 0) return 'This file is empty. Choose the file that contains your CV.';
  if (file.size > maxBytes) {
    return 'This file is larger than the upload limit. Upload a smaller PDF or DOCX file.';
  }
  return null;
}

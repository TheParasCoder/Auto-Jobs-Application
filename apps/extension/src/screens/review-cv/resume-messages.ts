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
  quarantined: { label: 'Waiting', tone: 'info' },
  scanning: { label: 'Checking', tone: 'info' },
  parsing: { label: 'Reading', tone: 'info' },
  parsed: { label: 'Ready', tone: 'success' },
  needs_manual: { label: 'Could not be read', tone: 'warning' },
  rejected: { label: 'Not accepted', tone: 'danger' },
  failed: { label: 'Something went wrong', tone: 'danger' },
};

/** What to do when a file cannot be used: in plain words, and short. */
export const MANUAL = 'Upload a text-based file or fill in by hand.';

/** Keyed by `statusReason` (CvRejectReason or CvManualReason). */
export const REASON_MESSAGES: Readonly<Record<string, string>> = {
  unrecognized_type: 'This is not a PDF or Word file. Upload your CV as PDF or DOCX.',
  too_large: 'This file is too big. Upload a smaller PDF or DOCX.',
  corrupt: `This file is damaged. Save it again and upload the new copy. ${MANUAL}`,
  encrypted: `This file has a password, so we cannot open it. ${MANUAL}`,
  macro_enabled: 'This file has macros. Save it as a plain DOCX or PDF, then upload it.',
  suspicious_content: 'We cannot accept this file. Save a clean PDF or DOCX and upload that.',
  limits_exceeded: 'This file is too long for us. Upload a shorter, text-based version.',
  scanned_no_text: `This looks like a scan or a photo. We found no text in it. ${MANUAL}`,
  unreadable: `We could not read the text in this file. ${MANUAL}`,
};

const STATUS_FALLBACK: Readonly<Record<CvAssetStatus, string>> = {
  quarantined: 'Your file is waiting for a quick safety check.',
  scanning: 'We are checking your file. This takes a few seconds.',
  parsing: 'We are reading your CV. This takes a few seconds.',
  parsed: '',
  needs_manual: `We found no text we could use. ${MANUAL}`,
  rejected: 'We could not accept this file. Upload your CV as a PDF or DOCX.',
  failed: 'Something went wrong while reading it. Try again, or upload it again.',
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
    return 'Only PDF and Word (DOCX) files work. Save your CV as one of those.';
  }
  if (file.size === 0) return 'This file is empty. Choose the file with your CV.';
  if (file.size > maxBytes) {
    return 'This file is too big. Upload a smaller PDF or DOCX.';
  }
  return null;
}

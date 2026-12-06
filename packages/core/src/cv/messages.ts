import type { CvAssetStatus, ResumeActionable } from '@jaa/contracts';

const UPLOAD_OTHER = 'Upload a text-based PDF or DOCX instead';
const MANUAL = 'or fill in your profile by hand';

const MANUAL_MESSAGES: Readonly<Record<string, string>> = {
  encrypted: `This file is password-protected, so we could not read it. Upload a copy without a password, ${MANUAL}.`,
  scanned_no_text: `This PDF holds scanned images without selectable text, so we could not read it. ${UPLOAD_OTHER}, ${MANUAL}.`,
  unreadable: `We could not read the text in this file. ${UPLOAD_OTHER}, ${MANUAL}.`,
};

const REJECT_MESSAGES: Readonly<Record<string, string>> = {
  unrecognized_type: 'This file is not a PDF or DOCX document. Upload a PDF or DOCX file.',
  too_large: 'This file is larger than the allowed size. Upload a smaller PDF or DOCX file.',
  corrupt: 'This file is damaged or incomplete, so it was not kept. Export it again and upload the new copy.',
  encrypted: 'This file is password-protected, so it was not kept. Upload a copy without a password.',
  macro_enabled:
    'This document contains macros, so it was not kept. Save it as a plain DOCX or PDF and upload that.',
  suspicious_content:
    'This file contains active or linked content that a CV does not need, so it was not kept. Export a plain PDF or DOCX and upload that.',
  limits_exceeded:
    'This file is too large or too complex to process safely, so it was not kept. Upload a simpler PDF or DOCX of up to 30 pages.',
};

const PROCESSING = 'We are checking and reading this file. This usually takes a few seconds.';
const FAILED = 'Something went wrong while processing this file. Try reading it again, or upload it again.';
const REJECTED = 'This file could not be accepted and was not kept. Upload a different PDF or DOCX file.';

/**
 * What the candidate is told about a CV and what they can do next. Plain language only: the text
 * never quotes the file, its name or a parser message.
 */
export function resumeActionable(status: CvAssetStatus, reason: string | null): ResumeActionable {
  switch (status) {
    case 'quarantined':
    case 'scanning':
    case 'parsing':
      return { message: PROCESSING, canFinishManually: false, canReplace: false };
    case 'parsed':
      return { message: '', canFinishManually: false, canReplace: true };
    case 'needs_manual':
      return {
        message: MANUAL_MESSAGES[reason ?? ''] ?? MANUAL_MESSAGES.unreadable ?? '',
        canFinishManually: true,
        canReplace: true,
      };
    case 'rejected':
      return {
        message: REJECT_MESSAGES[reason ?? ''] ?? REJECTED,
        canFinishManually: false,
        canReplace: true,
      };
    case 'failed':
      return { message: FAILED, canFinishManually: false, canReplace: true };
  }
}

// From parser failure codes to pipeline outcomes. Host side: imports no parser.
import type { CvRejectReason } from '@jaa/contracts';

import type { ExceededLimit, ParseFailure } from './errors';
import type { OutcomeDisposition, ParseOutcome } from './types';

const LIMITS: readonly ExceededLimit[] = ['file_size', 'pages', 'text', 'archive', 'memory', 'output'];

const exceededLimit = (failure: ParseFailure): ExceededLimit => {
  const limit = failure.detail.limit;
  return LIMITS.find((known) => known === limit) ?? 'text';
};

const rejected = (reason: CvRejectReason): ParseOutcome => ({ status: 'rejected', reason });

/**
 * | failure code                                   | outcome                                   |
 * | ---------------------------------------------- | ----------------------------------------- |
 * | password_protected                             | encrypted                                 |
 * | no_text with images in the file                | scanned                                   |
 * | no_text otherwise                              | unreadable / no_text                      |
 * | corrupt                                        | unreadable / corrupt                      |
 * | corrupt because of a DOCTYPE                   | rejected / suspicious_content             |
 * | timeout                                        | unreadable / timeout                      |
 * | internal (crash, no or malformed response)     | unreadable / crashed                      |
 * | too_many_pages                                 | limits_exceeded / pages                   |
 * | too_large for the whole file                   | rejected / too_large                      |
 * | too_large otherwise                            | limits_exceeded / text, archive, memory…  |
 * | macro_enabled                                  | rejected / macro_enabled                  |
 * | unsupported_type, legacy_ole_document, not_a_docx | rejected / unrecognized_type           |
 *
 * A truncated or damaged file therefore ends as `unreadable` when only the parser sees it. The
 * structural scan runs first in the pipeline and refuses the obvious cases as `rejected / corrupt`.
 */
export function toOutcome(failure: ParseFailure): ParseOutcome {
  switch (failure.code) {
    case 'password_protected':
      return { status: 'encrypted' };
    case 'no_text': {
      const pageCount = failure.detail.pageCount;
      return failure.detail.scanned === true
        ? { status: 'scanned', pageCount: typeof pageCount === 'number' ? pageCount : 0 }
        : { status: 'unreadable', reason: 'no_text' };
    }
    case 'corrupt':
      return failure.detail.doctype === true
        ? rejected('suspicious_content')
        : { status: 'unreadable', reason: 'corrupt' };
    case 'timeout':
      return { status: 'unreadable', reason: 'timeout' };
    case 'internal':
      return { status: 'unreadable', reason: 'crashed' };
    case 'too_many_pages':
      return { status: 'limits_exceeded', limit: 'pages' };
    case 'too_large': {
      const limit = exceededLimit(failure);
      return limit === 'file_size' ? rejected('too_large') : { status: 'limits_exceeded', limit };
    }
    case 'macro_enabled':
      return rejected('macro_enabled');
    case 'unsupported_type':
    case 'legacy_ole_document':
    case 'not_a_docx':
      return rejected('unrecognized_type');
  }
}

/**
 * The CV asset status an outcome leads to: text continues to fact extraction, a locked, scanned or
 * unreadable file goes back to the candidate (`needs_manual`), and a file that broke a limit or a
 * rule is refused.
 */
export function outcomeDisposition(outcome: ParseOutcome): OutcomeDisposition {
  switch (outcome.status) {
    case 'ok':
      return { status: 'parsed' };
    case 'encrypted':
      return { status: 'needs_manual', reason: 'encrypted' };
    case 'scanned':
      return { status: 'needs_manual', reason: 'scanned_no_text' };
    case 'unreadable':
      return { status: 'needs_manual', reason: 'unreadable' };
    case 'limits_exceeded':
      return { status: 'rejected', reason: 'limits_exceeded' };
    case 'rejected':
      return { status: 'rejected', reason: outcome.reason };
  }
}

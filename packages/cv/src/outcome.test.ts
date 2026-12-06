import { CV_MANUAL_REASONS, CV_REJECT_REASONS } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import type { FailureDetail } from './errors';
import { PARSE_FAILURE_CODES, ParseFailure, tooLarge } from './errors';
import { outcomeDisposition, toOutcome } from './outcome';

describe('toOutcome', () => {
  it('maps every failure code', () => {
    const outcome = (failure: ParseFailure) => toOutcome(failure);
    expect(outcome(new ParseFailure('password_protected', 'x'))).toEqual({ status: 'encrypted' });
    expect(outcome(new ParseFailure('no_text', 'x', { scanned: true, pageCount: 2 }))).toEqual({
      status: 'scanned',
      pageCount: 2,
    });
    expect(outcome(new ParseFailure('no_text', 'x', { scanned: false }))).toEqual({
      status: 'unreadable',
      reason: 'no_text',
    });
    expect(outcome(new ParseFailure('corrupt', 'x'))).toEqual({ status: 'unreadable', reason: 'corrupt' });
    expect(outcome(new ParseFailure('corrupt', 'x', { doctype: true }))).toEqual({
      status: 'rejected',
      reason: 'suspicious_content',
    });
    expect(outcome(new ParseFailure('timeout', 'x'))).toEqual({ status: 'unreadable', reason: 'timeout' });
    expect(outcome(new ParseFailure('internal', 'x'))).toEqual({ status: 'unreadable', reason: 'crashed' });
    expect(outcome(new ParseFailure('too_many_pages', 'x'))).toEqual({
      status: 'limits_exceeded',
      limit: 'pages',
    });
    expect(outcome(tooLarge('file_size', 'x'))).toEqual({ status: 'rejected', reason: 'too_large' });
    expect(outcome(tooLarge('archive', 'x'))).toEqual({ status: 'limits_exceeded', limit: 'archive' });
    expect(outcome(tooLarge('memory', 'x'))).toEqual({ status: 'limits_exceeded', limit: 'memory' });
    expect(outcome(new ParseFailure('too_large', 'x'))).toEqual({ status: 'limits_exceeded', limit: 'text' });
    expect(outcome(new ParseFailure('macro_enabled', 'x'))).toEqual({
      status: 'rejected',
      reason: 'macro_enabled',
    });
    for (const code of ['unsupported_type', 'legacy_ole_document', 'not_a_docx'] as const) {
      expect(outcome(new ParseFailure(code, 'x'))).toEqual({
        status: 'rejected',
        reason: 'unrecognized_type',
      });
    }
  });

  it('only ever produces reasons the contracts know', () => {
    for (const code of PARSE_FAILURE_CODES) {
      const details: FailureDetail[] = [{}, { scanned: true }, { doctype: true }, { limit: 'file_size' }];
      for (const detail of details) {
        const disposition = outcomeDisposition(toOutcome(new ParseFailure(code, 'x', detail)));
        expect(disposition.status).not.toBe('parsed');
        if (disposition.status === 'needs_manual') expect(CV_MANUAL_REASONS).toContain(disposition.reason);
        if (disposition.status === 'rejected') expect(CV_REJECT_REASONS).toContain(disposition.reason);
      }
    }
  });
});

describe('outcomeDisposition', () => {
  it('sends locked, scanned and unreadable files back to the candidate and refuses the rest', () => {
    expect(outcomeDisposition({ status: 'encrypted' })).toEqual({
      status: 'needs_manual',
      reason: 'encrypted',
    });
    expect(outcomeDisposition({ status: 'scanned', pageCount: 2 })).toEqual({
      status: 'needs_manual',
      reason: 'scanned_no_text',
    });
    expect(outcomeDisposition({ status: 'unreadable', reason: 'timeout' })).toEqual({
      status: 'needs_manual',
      reason: 'unreadable',
    });
    expect(outcomeDisposition({ status: 'limits_exceeded', limit: 'pages' })).toEqual({
      status: 'rejected',
      reason: 'limits_exceeded',
    });
    expect(outcomeDisposition({ status: 'rejected', reason: 'macro_enabled' })).toEqual({
      status: 'rejected',
      reason: 'macro_enabled',
    });
  });
});

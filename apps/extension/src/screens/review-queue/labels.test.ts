import { describe, expect, it } from 'vitest';
import { codeText, REVIEW_REASON_TEXT } from './labels';

describe('codeText', () => {
  it('says why a question waits in plain words, never as a raw code', () => {
    expect(codeText('basis_mismatch')).toBe(REVIEW_REASON_TEXT.basis_mismatch);
    expect(codeText('basis_unspecified')).toBe(REVIEW_REASON_TEXT.basis_unspecified);
    expect(codeText('basis_mismatch')).not.toMatch(/^Basis mismatch$/);
  });

  it('keeps sentences from the server and makes unknown codes readable', () => {
    expect(codeText('This employer does not allow automatic sending.')).toBe(
      'This employer does not allow automatic sending.',
    );
    expect(codeText('some_new_code')).toBe('Some new code');
  });
});

describe('REVIEW_REASON_TEXT', () => {
  it('does not claim the question names another currency (it may name none)', () => {
    expect(REVIEW_REASON_TEXT.currency_mismatch).not.toMatch(/another currency/);
  });
});

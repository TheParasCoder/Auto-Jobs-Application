import { describe, expect, it } from 'vitest';

import {
  dbErrorInfo,
  isCheckViolation,
  isForeignKeyViolation,
  isIdleTransactionTimeout,
  isLockTimeout,
  isNotNullViolation,
  isRetryableDbError,
  isSerializationFailure,
  isStatementTimeout,
  isUniqueViolation,
} from '../src/index';

/** What drizzle-orm throws: a wrapper whose message holds the SQL and the parameters. */
function wrapped(code: string, constraint?: string): Error {
  const driverError = Object.assign(new Error('driver message'), { code, constraint });
  return new Error('Failed query: insert into users ...\nparams: asha@example.test', { cause: driverError });
}

describe('database error helpers', () => {
  it('find the SQLSTATE and the constraint through the cause chain', () => {
    const error = wrapped('23505', 'users_issuer_subject_uq');
    expect(dbErrorInfo(error)).toEqual({ code: '23505', constraint: 'users_issuer_subject_uq' });
    expect(isUniqueViolation(error)).toBe(true);
    expect(isUniqueViolation(error, 'users_issuer_subject_uq')).toBe(true);
    expect(isUniqueViolation(error, 'other_uq')).toBe(false);

    const deeper = new Error('outer', { cause: new Error('middle', { cause: error }) });
    expect(isUniqueViolation(deeper, 'users_issuer_subject_uq')).toBe(true);
  });

  it('classify each kind and nothing else', () => {
    expect(isForeignKeyViolation(wrapped('23503', 'a_fk'), 'a_fk')).toBe(true);
    expect(isForeignKeyViolation(wrapped('23001', 'a_fk'), 'a_fk')).toBe(true);
    expect(isCheckViolation(wrapped('23514', 'a_ck'), 'a_ck')).toBe(true);
    expect(isNotNullViolation(wrapped('23502'))).toBe(true);
    expect(isSerializationFailure(wrapped('40001'))).toBe(true);
    expect(isSerializationFailure(wrapped('40P01'))).toBe(true);
    expect(isSerializationFailure(wrapped('23505'))).toBe(false);
    expect(isUniqueViolation(wrapped('23503'))).toBe(false);
    expect(dbErrorInfo(wrapped('23502'))).toEqual({ code: '23502', constraint: null });
  });

  it('classify the guard-rail timeouts of a PostgreSQL connection', () => {
    expect(isLockTimeout(wrapped('55P03'))).toBe(true);
    expect(isStatementTimeout(wrapped('57014'))).toBe(true);
    expect(isIdleTransactionTimeout(wrapped('25P03'))).toBe(true);
    for (const code of ['55P03', '57014', '25P03']) {
      expect(isSerializationFailure(wrapped(code)), code).toBe(false);
      expect(isUniqueViolation(wrapped(code)), code).toBe(false);
    }
    expect(isLockTimeout(wrapped('57014'))).toBe(false);
    expect(isStatementTimeout(wrapped('55P03'))).toBe(false);
    expect(isIdleTransactionTimeout(wrapped('57014'))).toBe(false);
  });

  it('retryable = nothing was applied and a second try can succeed', () => {
    for (const code of ['40001', '40P01', '55P03'])
      expect(isRetryableDbError(wrapped(code)), code).toBe(true);
    // A statement that ran out of time, a session killed for idling, and every constraint violation
    // fail the same way again.
    for (const code of ['57014', '25P03', '23505', '23503', '23514', '23502']) {
      expect(isRetryableDbError(wrapped(code)), code).toBe(false);
    }
    expect(isRetryableDbError(new Error('plain'))).toBe(false);
  });

  it('ignore things that are not database errors', () => {
    for (const value of [
      null,
      undefined,
      'boom',
      42,
      new Error('plain'),
      { code: 'ECONNREFUSED' },
      { code: 23505 },
    ]) {
      expect(dbErrorInfo(value)).toBeNull();
      expect(isUniqueViolation(value)).toBe(false);
      expect(isSerializationFailure(value)).toBe(false);
    }
  });

  it('survive a cause cycle', () => {
    const a: { cause?: unknown } = {};
    const b = { cause: a };
    a.cause = b;
    expect(dbErrorInfo(a)).toBeNull();
  });

  it('never return the message', () => {
    const info = dbErrorInfo(wrapped('23505', 'users_issuer_subject_uq'));
    expect(JSON.stringify(info)).not.toContain('example.test');
  });
});

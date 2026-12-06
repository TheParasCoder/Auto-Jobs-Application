// Driver-independent classification of PostgreSQL errors.
//
// drizzle-orm wraps every driver error in an Error whose message is `Failed query: <sql>` followed by
// the bound parameters (emails, token hashes, ...). That message must never be logged or sent to a
// client. The SQLSTATE and the constraint name sit on `.cause` (node-postgres and PGlite alike), so
// these helpers walk the cause chain and expose only those two safe facts.

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
// PostgreSQL 18+ reports a violated ON DELETE/UPDATE RESTRICT with its own SQLSTATE.
const RESTRICT_VIOLATION = '23001';
const CHECK_VIOLATION = '23514';
const NOT_NULL_VIOLATION = '23502';
const SERIALIZATION_FAILURE = '40001';
const DEADLOCK_DETECTED = '40P01';
// The three guard rails createDb() sets on every PostgreSQL connection (PGlite enforces none of them).
const LOCK_NOT_AVAILABLE = '55P03';
const QUERY_CANCELED = '57014';
const IDLE_IN_TRANSACTION_SESSION_TIMEOUT = '25P03';

const SQLSTATE = /^[0-9A-Z]{5}$/;
const MAX_CAUSE_DEPTH = 8;

export interface DbErrorInfo {
  /** The 5-character SQLSTATE, e.g. `23505`. */
  readonly code: string;
  /** The violated constraint or unique index, when the server names one. */
  readonly constraint: string | null;
}

function readString(source: object, key: string): string | null {
  const value: unknown = Reflect.get(source, key);
  return typeof value === 'string' && value !== '' ? value : null;
}

/** SQLSTATE + constraint name of a database error, or null when `error` is not one. Safe to log. */
export function dbErrorInfo(error: unknown): DbErrorInfo | null {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) return null;
    const code = readString(current, 'code');
    if (code !== null && SQLSTATE.test(code)) {
      return { code, constraint: readString(current, 'constraint') };
    }
    current = Reflect.get(current, 'cause');
  }
  return null;
}

function matches(error: unknown, code: string, constraintName?: string): boolean {
  const info = dbErrorInfo(error);
  if (info === null || info.code !== code) return false;
  return constraintName === undefined || info.constraint === constraintName;
}

/** `isUniqueViolation(error, 'applications_user_id_canonical_job_id_uq')` */
export function isUniqueViolation(error: unknown, constraintName?: string): boolean {
  return matches(error, UNIQUE_VIOLATION, constraintName);
}

/** A missing referenced row, or a row that is still referenced (NO ACTION and RESTRICT alike). */
export function isForeignKeyViolation(error: unknown, constraintName?: string): boolean {
  return (
    matches(error, FOREIGN_KEY_VIOLATION, constraintName) ||
    matches(error, RESTRICT_VIOLATION, constraintName)
  );
}

export function isCheckViolation(error: unknown, constraintName?: string): boolean {
  return matches(error, CHECK_VIOLATION, constraintName);
}

export function isNotNullViolation(error: unknown): boolean {
  return matches(error, NOT_NULL_VIOLATION);
}

/** A transaction that lost a serialization race or a deadlock: the caller may retry it as a whole. */
export function isSerializationFailure(error: unknown): boolean {
  const code = dbErrorInfo(error)?.code;
  return code === SERIALIZATION_FAILURE || code === DEADLOCK_DETECTED;
}

/**
 * A statement gave up waiting for a lock (`lock_timeout`, 10 s; also `NOWAIT`): another transaction
 * holds the row, the table or the advisory lock for too long. Nothing was changed; retrying later is safe.
 */
export function isLockTimeout(error: unknown): boolean {
  return matches(error, LOCK_NOT_AVAILABLE);
}

/**
 * The server cancelled the statement: `statement_timeout` (30 s by default), or an operator's cancel
 * request, which PostgreSQL reports with the same SQLSTATE. Not retried automatically: a statement
 * that ran out of time once usually does so again.
 */
export function isStatementTimeout(error: unknown): boolean {
  return matches(error, QUERY_CANCELED);
}

/**
 * The server ended the session because a transaction sat idle for 60 s
 * (`idle_in_transaction_session_timeout`): the transaction was held open across slow work that is not
 * a database statement, typically a provider call. The transaction is rolled back. This is a
 * programming error to fix (no transaction may span a provider call), not a condition to retry blindly.
 */
export function isIdleTransactionTimeout(error: unknown): boolean {
  return matches(error, IDLE_IN_TRANSACTION_SESSION_TIMEOUT);
}

/**
 * The transaction did nothing wrong and nothing of it was applied: it lost a serialization race or a
 * deadlock, or could not get a lock in time. Running the WHOLE transaction again is safe and likely
 * to succeed. For job handlers: fail with a retry, not dead.
 */
export function isRetryableDbError(error: unknown): boolean {
  return isSerializationFailure(error) || isLockTimeout(error);
}

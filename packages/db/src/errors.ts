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

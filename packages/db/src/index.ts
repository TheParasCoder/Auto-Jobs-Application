// Schema, database factory, queue primitives and error classification. No business queries live
// here: @jaa/core owns them and takes `db: Db` as the first parameter of every repository function.
export * from './schema';
export { createDb, defaultMigrationsFolder, runMigrations } from './client';
export type {
  CreateDbOptions,
  Db,
  DbDriver,
  DbHandle,
  RowsResult,
  RowsResultHKT,
  RunMigrationsOptions,
} from './client';
export {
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
} from './errors';
export type { DbErrorInfo } from './errors';
export {
  claim,
  claimWithExpired,
  complete,
  countByStatus,
  DEFAULT_MAX_ATTEMPTS,
  enqueue,
  expireExhausted,
  extendLease,
  fail,
  LEASE_EXPIRED_ERROR,
  oldestQueuedAt,
  purgeFinished,
  release,
} from './queue';
export type {
  ClaimOptions,
  ClaimResult,
  CompleteOptions,
  EnqueueInput,
  EnqueueResult,
  ExtendLeaseOptions,
  FailOptions,
  JobRow,
  ReleaseOptions,
} from './queue';

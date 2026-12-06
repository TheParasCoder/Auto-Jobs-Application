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
  isNotNullViolation,
  isSerializationFailure,
  isUniqueViolation,
} from './errors';
export type { DbErrorInfo } from './errors';
export {
  claim,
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
} from './queue';
export type {
  ClaimOptions,
  CompleteOptions,
  EnqueueInput,
  EnqueueResult,
  ExtendLeaseOptions,
  FailOptions,
  JobRow,
} from './queue';

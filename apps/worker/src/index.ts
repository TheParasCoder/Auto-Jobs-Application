// @jaa/worker as a library: the runner (tests, e2e, the local lite stack run it in-process).
export { startWorker } from './runner';
export type { WorkerHandle, WorkerOptions } from './runner';
export { runBootChecks, WORKER_SHUTDOWN_GRACE_MS, workerOptionsFromConfig } from './boot';
export type { BootCheckDeps, BootCheckResult } from './boot';

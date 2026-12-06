// `maintenance.sweep` (40-worker sections 2, 6 and 7): releases state nobody is working on any
// more, applies the retention periods and reports the queue's health as plain numbers.
import { countByStatus, cvAssets, expireExhausted, jobs, oldestQueuedAt, searchRuns } from '@jaa/db';
import { isAppError } from '@jaa/platform';
import { and, inArray, lt, notExists, sql } from 'drizzle-orm';

import type { AppContext } from '../context';
import { failAbandonedCvProcessing } from '../cv';
import { markStaleFeedJobs } from '../discovery';
import { sweepAutoRuns } from '../runs';
import { emptyRetentionResult, RETENTION_STEP_NAMES, RETENTION_STEPS } from './retention';
import type { RetentionResult } from './retention';
import { MAINTENANCE_SETTINGS, SEARCH_ABANDONED_ERROR } from './settings';

/** What one sweep did. Numbers only: this object is logged as it is. */
export interface MaintenanceSweepResult {
  /** Queue jobs buried because their worker died on the last allowed attempt. */
  jobsBuried: number;
  /** Auto runs moved to `expired` (pending items went back to `draft_ready`). */
  runsExpired: number;
  /** Open runs closed because nothing was left to do. */
  runsSettled: number;
  /** Submit / reconcile jobs enqueued for attempts nobody was working on. */
  attemptsRecovered: number;
  /** CVs taken out of "processing" because no job would ever finish them. */
  cvsAbandoned: number;
  /** Searches closed as failed because no job would ever finish them. */
  searchesAbandoned: number;
  /** Shared postings marked `stale`. */
  jobsMarkedStale: number;
  /** Quarantined files without a CV row that were removed. */
  orphanObjects: number;
  /** Rows deleted by each retention rule. */
  retention: RetentionResult;
  /** Applications waiting for the candidate to say what happened (alert when this grows). */
  unknownOutcomes: number;
  /** Seconds the oldest due job has been waiting; 0 when nothing is due. */
  oldestQueuedJobAgeSeconds: number;
  queuedJobs: number;
  runningJobs: number;
  deadJobs: number;
  /** Names of the steps that failed; the others still ran. */
  failedSteps: string[];
}

export interface MaintenanceSweepOptions {
  /** Checked between steps: a sweep that is told to stop throws and is retried later. */
  signal?: AbortSignal;
}

const QUARANTINE_PREFIX = 'quarantine/';
const QUARANTINE_KEY = /^quarantine\/[0-9a-f-]{36}\/([0-9a-f-]{36})\/original\.(?:pdf|docx)$/;

/** Searches still `queued` / `running` although no `search.execute` job is queued or running for them. */
async function failAbandonedSearches(ctx: AppContext, now: Date): Promise<number> {
  const liveJob = ctx.db
    .select({ one: sql`1` })
    .from(jobs)
    .where(
      and(
        sql`${jobs.kind} = 'search.execute'`,
        inArray(jobs.status, ['queued', 'running']),
        sql`${jobs.payload}->>'runId' = ${searchRuns.id}::text`,
      ),
    );
  const rows = await ctx.db
    .update(searchRuns)
    .set({ status: 'failed', errorCode: SEARCH_ABANDONED_ERROR, finishedAt: now, updatedAt: now })
    .where(
      and(
        inArray(searchRuns.status, ['queued', 'running']),
        lt(searchRuns.updatedAt, new Date(now.getTime() - MAINTENANCE_SETTINGS.searchAbandonedAfterMs)),
        notExists(liveJob),
      ),
    )
    .returning({ id: searchRuns.id });
  return rows.length;
}

/**
 * Quarantined files no CV row names: an upload whose request died between the storage write and
 * the database commit. Only objects older than an hour are touched, so a running upload is safe.
 */
async function deleteOrphanQuarantineObjects(ctx: AppContext, now: Date): Promise<number> {
  const keys = (await ctx.storage.list(QUARANTINE_PREFIX)).slice(0, MAINTENANCE_SETTINGS.orphanScanLimit);
  const assetIdByKey = new Map<string, string>();
  for (const key of keys) {
    const assetId = QUARANTINE_KEY.exec(key)?.[1];
    if (assetId !== undefined) assetIdByKey.set(key, assetId);
  }
  if (assetIdByKey.size === 0) return 0;
  const known = await ctx.db
    .select({ id: cvAssets.id })
    .from(cvAssets)
    .where(inArray(cvAssets.id, [...new Set(assetIdByKey.values())]));
  const knownIds = new Set(known.map((row) => row.id));
  const oldBefore = now.getTime() - MAINTENANCE_SETTINGS.orphanObjectAfterMs;
  let deleted = 0;
  for (const [key, assetId] of assetIdByKey) {
    if (knownIds.has(assetId)) continue;
    const info = await ctx.storage.head(key);
    if (info === null || info.lastModified.getTime() > oldBefore) continue;
    await ctx.storage.delete(key);
    deleted += 1;
  }
  return deleted;
}

function failureCode(error: unknown): string {
  if (isAppError(error)) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code)) return code;
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * Runs every maintenance step once. Each step is independent and safe to repeat; a step that fails
 * is logged by name and error code and the remaining steps still run. Nothing but counts is logged.
 */
export async function runMaintenanceSweep(
  ctx: AppContext,
  options: MaintenanceSweepOptions = {},
): Promise<MaintenanceSweepResult> {
  const log = ctx.logger.child({ job: 'maintenance.sweep' });
  const result: MaintenanceSweepResult = {
    jobsBuried: 0,
    runsExpired: 0,
    runsSettled: 0,
    attemptsRecovered: 0,
    cvsAbandoned: 0,
    searchesAbandoned: 0,
    jobsMarkedStale: 0,
    orphanObjects: 0,
    retention: emptyRetentionResult(),
    unknownOutcomes: 0,
    oldestQueuedJobAgeSeconds: 0,
    queuedJobs: 0,
    runningJobs: 0,
    deadJobs: 0,
    failedSteps: [],
  };

  const step = async (name: string, run: (now: Date) => Promise<void>): Promise<void> => {
    options.signal?.throwIfAborted();
    try {
      await run(ctx.clock.now());
    } catch (error) {
      result.failedSteps.push(name);
      log.error('maintenance step failed', { step: name, failure: failureCode(error) });
    }
  };

  // Release abandoned state first, so the rows it closes can age out under the retention rules.
  await step('jobs_buried', async (now) => {
    result.jobsBuried = (await expireExhausted(ctx.db, { now })).length;
  });
  await step('auto_runs', async () => {
    const runs = await sweepAutoRuns(ctx);
    result.runsExpired = runs.expired;
    result.runsSettled = runs.settled;
    result.attemptsRecovered = runs.recovered;
    result.unknownOutcomes = runs.unknownOutcomes;
  });
  await step('cv_abandoned', async (now) => {
    result.cvsAbandoned = await failAbandonedCvProcessing(ctx, {
      before: new Date(now.getTime() - MAINTENANCE_SETTINGS.cvAbandonedAfterMs),
    });
  });
  await step('search_abandoned', async (now) => {
    result.searchesAbandoned = await failAbandonedSearches(ctx, now);
  });
  await step('jobs_stale', async () => {
    result.jobsMarkedStale = await markStaleFeedJobs(ctx);
  });

  for (const name of RETENTION_STEP_NAMES) {
    await step(`retention_${name}`, async (now) => {
      result.retention[name] = await RETENTION_STEPS[name](ctx, now);
    });
  }

  await step('orphan_objects', async (now) => {
    result.orphanObjects = await deleteOrphanQuarantineObjects(ctx, now);
  });

  await step('queue_health', async (now) => {
    const counts = await countByStatus(ctx.db);
    result.queuedJobs = counts.queued;
    result.runningJobs = counts.running;
    result.deadJobs = counts.dead;
    const oldest = await oldestQueuedAt(ctx.db);
    result.oldestQueuedJobAgeSeconds =
      oldest === null ? 0 : Math.max(0, Math.floor((now.getTime() - oldest.getTime()) / 1000));
  });

  const { retention, failedSteps, ...numbers } = result;
  const deleted = Object.fromEntries(
    Object.entries(retention).map(([name, count]) => [
      `deleted${name[0]?.toUpperCase()}${name.slice(1)}`,
      count,
    ]),
  );
  log.info('maintenance sweep finished', { ...numbers, ...deleted, failedSteps: failedSteps.length });
  // The two alert numbers of 40-worker section 6, on a line of their own so a log filter can find them.
  if (result.unknownOutcomes > 0) {
    log.warn('applications awaiting manual reconciliation', { unknownOutcomes: result.unknownOutcomes });
  }
  return result;
}

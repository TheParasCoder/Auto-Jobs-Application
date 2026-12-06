// Run lifecycle (40-worker section 7): when a run is over, what happens to its pending items, and
// the sweeps `maintenance.sweep` calls. Every function that takes `tx` must be given a transaction
// handle; the others open their own transactions.
import { applicationAttempts, applications, autoRuns } from '@jaa/db';
import type { Db } from '@jaa/db';
import { and, eq, inArray, lt, lte } from 'drizzle-orm';

import { findApplication } from '../applications/records';
import { transitionApplication, writeApplicationEvent } from '../applications/transition';
import type { AppContext } from '../context';
import { lockRun, loadRunItems, moveRunItem, writeRunEvent } from './records';
import type { AutoRunRow } from './records';
import { AUTO_RUN_SETTINGS } from './settings';

/** Dedupe key of the reconcile job of one attempt: at most one unfinished job per attempt. */
export function reconcileDedupeKey(attemptId: string): string {
  return `reconcile:${attemptId}`;
}

/**
 * Takes one item out of a run without sending it: the application goes `queued -> draft_ready`
 * (the draft is untouched and can enter a new run) and the item becomes `cancelled`. Does nothing
 * for an application that is no longer `queued` (in flight, skipped, already released).
 */
export async function releaseQueuedItem(
  tx: Db,
  input: { runId: string; userId: string; applicationId: string; reason: string; now: Date },
): Promise<boolean> {
  const { runId, userId, applicationId, reason, now } = input;
  const application = await findApplication(tx, userId, applicationId);
  let released = false;
  if (application?.status === 'queued' && application.runId === runId) {
    await transitionApplication(tx, {
      applicationId,
      userId,
      to: 'draft_ready',
      reason,
      now,
      runId,
      set: { runId: null, mode: null },
    });
    released = true;
  }
  const moved = await moveRunItem(tx, { runId, applicationId, from: ['pending'], to: 'cancelled', now });
  if (released || moved) {
    if (application !== null) {
      await writeApplicationEvent(tx, {
        userId,
        applicationId,
        runId,
        type: 'run_item_cancelled',
        detail: { reason },
        at: now,
      });
    }
  }
  return released;
}

/**
 * Closes a run that has nothing left to do: `stopping -> stopped` once no item is in flight, and
 * `active | paused -> completed` once every item is done, in review, cancelled or failed. Call it
 * at the end of every transaction that changed an item. Returns the status the run has afterwards.
 */
export async function settleAutoRun(
  tx: Db,
  input: { runId: string; userId: string; now: Date },
): Promise<AutoRunRow['status'] | null> {
  const run = await lockRun(tx, input.userId, input.runId);
  if (run === null) return null;
  if (run.status !== 'active' && run.status !== 'paused' && run.status !== 'stopping') return run.status;
  const items = await loadRunItems(tx, run.id);
  const inFlight = items.filter((item) => item.state === 'in_flight').length;
  const pending = items.filter((item) => item.state === 'pending').length;
  const { now } = input;

  if (run.status === 'stopping') {
    if (inFlight > 0) return run.status;
    await tx
      .update(autoRuns)
      .set({ status: 'stopped', stoppedAt: now, updatedAt: now })
      .where(eq(autoRuns.id, run.id));
    await writeRunEvent(tx, { userId: run.userId, runId: run.id, type: 'run_stopped', at: now });
    return 'stopped';
  }
  if (inFlight > 0 || pending > 0) return run.status;
  await tx
    .update(autoRuns)
    .set({ status: 'completed', completedAt: now, updatedAt: now })
    .where(eq(autoRuns.id, run.id));
  await writeRunEvent(tx, {
    userId: run.userId,
    runId: run.id,
    type: 'run_completed',
    detail: {
      done: items.filter((item) => item.state === 'done').length,
      review: items.filter((item) => item.state === 'review').length,
      failed: items.filter((item) => item.state === 'failed').length,
      cancelled: items.filter((item) => item.state === 'cancelled').length,
    },
    at: now,
  });
  return 'completed';
}

/**
 * Ends an `active` or `paused` run whose consent ran out: the run becomes `expired`, pending items
 * return to `draft_ready` (a new run with fresh consent is needed), in-flight items are left to
 * finish through reconciliation. `run` must have been read under `lockRun` in this transaction.
 */
export async function expireAutoRun(tx: Db, run: AutoRunRow, now: Date): Promise<boolean> {
  if (run.status !== 'active' && run.status !== 'paused') return false;
  await tx.update(autoRuns).set({ status: 'expired', updatedAt: now }).where(eq(autoRuns.id, run.id));
  const items = await loadRunItems(tx, run.id);
  let released = 0;
  for (const item of items) {
    if (item.state !== 'pending') continue;
    await releaseQueuedItem(tx, {
      runId: run.id,
      userId: run.userId,
      applicationId: item.applicationId,
      reason: 'run_expired',
      now,
    });
    released += 1;
  }
  await writeRunEvent(tx, {
    userId: run.userId,
    runId: run.id,
    type: 'run_expired',
    detail: { released, inFlight: items.filter((item) => item.state === 'in_flight').length },
    at: now,
  });
  return true;
}

/** `maintenance.sweep`: expires every `active` / `paused` run past its `expires_at`. Returns how many. */
export async function expireDueAutoRuns(ctx: AppContext): Promise<number> {
  const now = ctx.clock.now();
  const due = await ctx.db
    .select({ id: autoRuns.id, userId: autoRuns.userId })
    .from(autoRuns)
    .where(and(inArray(autoRuns.status, ['active', 'paused']), lte(autoRuns.expiresAt, now)))
    .limit(500);
  let expired = 0;
  for (const row of due) {
    const done = await ctx.db.transaction(async (tx) => {
      const run = await lockRun(tx, row.userId, row.id);
      if (run === null || now.getTime() < run.expiresAt.getTime()) return false;
      return expireAutoRun(tx, run, now);
    });
    if (done) expired += 1;
  }
  return expired;
}

/**
 * `maintenance.sweep`: closes open runs whose items were all settled elsewhere (an application
 * skipped or reconciled by hand changes its item without touching the run). Returns how many closed.
 */
export async function settleOpenAutoRuns(ctx: AppContext): Promise<number> {
  const now = ctx.clock.now();
  const open = await ctx.db
    .select({ id: autoRuns.id, userId: autoRuns.userId, status: autoRuns.status })
    .from(autoRuns)
    .where(inArray(autoRuns.status, ['active', 'paused', 'stopping']))
    .limit(500);
  let closed = 0;
  for (const row of open) {
    const after = await ctx.db.transaction((tx) =>
      settleAutoRun(tx, { runId: row.id, userId: row.userId, now }),
    );
    if (after !== null && after !== row.status) closed += 1;
  }
  return closed;
}

/**
 * `maintenance.sweep`: picks up attempts whose job died for good. An attempt left in `sending` or
 * `unknown` gets a reconcile job (never a second send); one left in `prepared` gets its submit job
 * again (nothing was sent). Only applications still `submitting` are touched. Returns the jobs enqueued.
 */
export async function recoverStaleAttempts(ctx: AppContext): Promise<number> {
  const now = ctx.clock.now();
  const before = new Date(now.getTime() - AUTO_RUN_SETTINGS.staleAttemptMs);
  const stale = await ctx.db
    .select({
      id: applicationAttempts.id,
      status: applicationAttempts.status,
      applicationId: applicationAttempts.applicationId,
      runId: applicationAttempts.runId,
    })
    .from(applicationAttempts)
    .innerJoin(
      applications,
      and(
        eq(applications.id, applicationAttempts.applicationId),
        eq(applications.userId, applicationAttempts.userId),
      ),
    )
    .where(
      and(
        inArray(applicationAttempts.status, ['prepared', 'sending', 'unknown']),
        eq(applications.status, 'submitting'),
        lt(applicationAttempts.updatedAt, before),
      ),
    )
    .limit(500);
  let enqueued = 0;
  for (const attempt of stale) {
    if (attempt.status === 'prepared') {
      if (attempt.runId === null) continue;
      await ctx.queue.enqueue(ctx.db, {
        kind: 'application.submit',
        payload: { applicationId: attempt.applicationId, runId: attempt.runId },
        dedupeKey: `recover:${attempt.id}`,
      });
      enqueued += 1;
      continue;
    }
    const result = await ctx.queue.enqueue(ctx.db, {
      kind: 'application.reconcile',
      payload: { attemptId: attempt.id },
      dedupeKey: reconcileDedupeKey(attempt.id),
    });
    if (!result.deduped) enqueued += 1;
  }
  return enqueued;
}

export interface AutoRunSweepResult {
  /** Runs moved to `expired`. */
  expired: number;
  /** Open runs closed because nothing was left to do. */
  settled: number;
  /** Jobs enqueued for attempts nobody was working on. */
  recovered: number;
  /** Applications waiting for the candidate to reconcile by hand (a count for alerts, no ids). */
  unknownOutcomes: number;
}

/** Everything `maintenance.sweep` has to do for auto runs, in the right order. Safe to run at any time. */
export async function sweepAutoRuns(ctx: AppContext): Promise<AutoRunSweepResult> {
  const expired = await expireDueAutoRuns(ctx);
  const recovered = await recoverStaleAttempts(ctx);
  const settled = await settleOpenAutoRuns(ctx);
  const unknown = await ctx.db
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.status, 'unknown_outcome'));
  return { expired, settled, recovered, unknownOutcomes: unknown.length };
}

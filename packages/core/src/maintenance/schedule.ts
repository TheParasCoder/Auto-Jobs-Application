// The scheduler tick of 40-worker section 1. The worker calls `scheduleRecurring` at start and every
// 60 s; dedupe keys make it safe to call from any number of workers as often as they like.
import { jobs } from '@jaa/db';
import { and, eq, gt, inArray, or } from 'drizzle-orm';

import type { AppContext } from '../context';
import { enqueueDueFeedRefreshes } from '../discovery';
import { MAINTENANCE_SETTINGS, MAINTENANCE_SWEEP_DEDUPE_KEY } from './settings';

export interface ScheduleRecurringResult {
  /** True when this tick enqueued a `maintenance.sweep`. */
  sweepEnqueued: boolean;
  /** `feed.refresh` jobs newly enqueued for boards that are due. */
  feedRefreshes: number;
}

/** A sweep is waiting or running, or one was enqueued within the sweep interval. */
async function sweepIsRecent(ctx: AppContext, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - MAINTENANCE_SETTINGS.sweepIntervalMs);
  const [row] = await ctx.db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.kind, 'maintenance.sweep'),
        or(inArray(jobs.status, ['queued', 'running']), gt(jobs.runAt, since)),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Enqueues what has to happen periodically: one `maintenance.sweep` per sweep interval and one
 * `feed.refresh` per board whose refresh interval has passed. Never more than one unfinished job of
 * each (dedupe keys `maintenance.sweep` and `feed.refresh:<boardId>`).
 */
export async function scheduleRecurring(ctx: AppContext): Promise<ScheduleRecurringResult> {
  const now = ctx.clock.now();
  let sweepEnqueued = false;
  if (!(await sweepIsRecent(ctx, now))) {
    const result = await ctx.queue.enqueue(ctx.db, {
      kind: 'maintenance.sweep',
      payload: {},
      dedupeKey: MAINTENANCE_SWEEP_DEDUPE_KEY,
      // Housekeeping never competes with a candidate's own jobs.
      priority: -10,
      maxAttempts: 2,
    });
    sweepEnqueued = !result.deduped;
  }
  const feedRefreshes = await enqueueDueFeedRefreshes(ctx);
  return { sweepEnqueued, feedRefreshes };
}

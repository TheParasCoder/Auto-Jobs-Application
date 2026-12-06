import { STATUS_BUCKET, ZERO_SEARCH_COUNTS } from '@jaa/contracts';
import type { ApplicationCounters, Counters, CountersQuery, CounterBucket } from '@jaa/contracts';
import { applications } from '@jaa/db';
import { eq, sql } from 'drizzle-orm';

import type { AppContext } from '../context';
import { computeRunCounts, loadLatestSearchRun, loadSearchRun } from './search';

const BUCKET_FIELD: Readonly<Record<CounterBucket, keyof ApplicationCounters>> = {
  ready: 'ready',
  needs_review: 'needsReview',
  in_progress: 'inProgress',
  confirmed_submitted: 'confirmedSubmitted',
  manually_reported: 'manuallyReported',
};

/**
 * `countersGet`. Search: the counters of the named run (or the latest one), where
 * `ready + needsReview + excluded = uniqueMatches`. Applications: there is one application per user
 * and canonical job and each status belongs to at most one bucket, so nothing is counted twice.
 */
export async function getCounters(ctx: AppContext, userId: string, query: CountersQuery): Promise<Counters> {
  const run =
    query.runId === undefined
      ? await loadLatestSearchRun(ctx.db, userId)
      : await loadSearchRun(ctx.db, userId, query.runId);
  const search =
    run === null
      ? null
      : run.status === 'completed' || run.status === 'partial'
        ? await computeRunCounts(ctx.db, userId, run.id, run.params.routeFilter)
        : { ...ZERO_SEARCH_COUNTS };

  const byStatus = await ctx.db
    .select({ status: applications.status, count: sql<number>`count(*)::int` })
    .from(applications)
    .where(eq(applications.userId, userId))
    .groupBy(applications.status);
  const counters: ApplicationCounters = {
    ready: 0,
    needsReview: 0,
    inProgress: 0,
    confirmedSubmitted: 0,
    manuallyReported: 0,
  };
  for (const row of byStatus) {
    const bucket = STATUS_BUCKET[row.status];
    if (bucket !== null) counters[BUCKET_FIELD[bucket]] += row.count;
  }
  return { search, applications: counters };
}

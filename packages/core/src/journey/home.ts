// The Home screen: where the candidate stands in the journey, the ONE next action, counters,
// outcomes and the "Follow up?" list. Everything is computed from server state on every read.
import { APPLICATION_OUTCOMES, MAX_FOLLOW_UPS, OUTCOME_STATUSES } from '@jaa/contracts';
import type {
  ApplicationStatus,
  FollowUp,
  HomeSummary,
  NextAction,
  NextActionKind,
  OutcomeCounts,
} from '@jaa/contracts';
import { applications, searchResults } from '@jaa/db';
import type { Db } from '@jaa/db';
import { followUpCutoff, planJourney, wholeDaysBetween } from '@jaa/domain';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

import { getOnboarding } from '../auth/me';
import { countPreparing } from '../auto-apply/prepare';
import { getAutoApplyState } from '../auto-apply/state';
import type { AppContext } from '../context';
import { getCounters } from '../discovery/counters';
import { loadJobLinks, loadVisibleJobs, toJobSummary } from '../discovery/job-records';
import { loadLatestSearchRun } from '../discovery/search';

/** `coalesce(submitted_at, manual_reported_at)`: when the application left. */
const SENT_AT = sql<Date>`coalesce(${applications.submittedAt}, ${applications.manualReportedAt})`;

function followUpWhere(userId: string, now: Date) {
  return and(
    eq(applications.userId, userId),
    inArray(applications.status, [...OUTCOME_STATUSES]),
    isNull(applications.outcome),
    sql`${SENT_AT} <= ${followUpCutoff(now)}`,
  );
}

async function loadFollowUps(
  ctx: Pick<AppContext, 'clock'>,
  db: Db,
  userId: string,
  now: Date,
): Promise<HomeSummary['followUps']> {
  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(applications)
    .where(followUpWhere(userId, now));
  const rows = await db
    .select()
    .from(applications)
    .where(followUpWhere(userId, now))
    .orderBy(asc(SENT_AT), asc(applications.id))
    .limit(MAX_FOLLOW_UPS);
  const jobIds = rows.map((row) => row.canonicalJobId);
  const jobs = await loadVisibleJobs(db, userId, jobIds);
  const links = await loadJobLinks(db, userId, jobIds);
  const items: FollowUp[] = [];
  for (const row of rows) {
    const job = jobs.get(row.canonicalJobId);
    const sentAt = row.submittedAt ?? row.manualReportedAt;
    if (
      job === undefined ||
      sentAt === null ||
      (row.status !== 'submitted' && row.status !== 'submitted_manual')
    ) {
      continue;
    }
    items.push({
      applicationId: row.id,
      job: toJobSummary(job, links.get(job.id)?.routeLabel ?? null, ctx.clock.now()),
      status: row.status,
      sentAt: sentAt.toISOString(),
      daysSince: wholeDaysBetween(sentAt, now),
    });
  }
  return { items, total };
}

async function countOutcomes(db: Db, userId: string): Promise<OutcomeCounts> {
  const rows = await db
    .select({ outcome: applications.outcome, n: sql<number>`count(*)::int` })
    .from(applications)
    .where(and(eq(applications.userId, userId), isNotNull(applications.outcome)))
    .groupBy(applications.outcome);
  const counts = Object.fromEntries(APPLICATION_OUTCOMES.map((outcome) => [outcome, 0])) as OutcomeCounts;
  for (const row of rows) if (row.outcome !== null) counts[row.outcome] = row.n;
  return counts;
}

/** Relevant ready matches of the run that have no application yet (the "Review matches" button). */
async function countOpenMatches(db: Db, userId: string, runId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(searchResults)
    .where(
      and(
        eq(searchResults.runId, runId),
        eq(searchResults.userId, userId),
        eq(searchResults.classification, 'ready'),
        sql`not exists (select 1 from ${applications} where ${applications.userId} = ${userId} and ${applications.canonicalJobId} = ${searchResults.canonicalJobId})`,
      ),
    );
  return row?.n ?? 0;
}

/** The application the button opens when there is exactly one obvious one. */
async function firstApplicationIn(
  db: Db,
  userId: string,
  statuses: readonly ApplicationStatus[],
): Promise<string | null> {
  const [row] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.userId, userId), inArray(applications.status, [...statuses])))
    .orderBy(asc(applications.updatedAt), asc(applications.id))
    .limit(1);
  return row?.id ?? null;
}

const ACTION_STATUSES: Partial<Record<NextActionKind, readonly ApplicationStatus[]>> = {
  resolve_unknown: ['unknown_outcome'],
  answer_questions: ['needs_review'],
  submit_guided: ['draft_ready'],
};

/**
 * `homeSummary`: "You are here" and the one big button (`planJourney` of the domain), the counters
 * of `countersGet`, outcome counts ("3 interviews"), the applications due for a follow-up (sent or
 * applied 14 days ago or more by the server clock, no outcome; oldest first) and the Auto apply switch.
 */
export async function getHomeSummary(ctx: AppContext, userId: string): Promise<HomeSummary> {
  const now = ctx.clock.now();
  const { db } = ctx;
  const onboarding = await getOnboarding(db, userId);
  const byStatus = await db
    .select({ status: applications.status, n: sql<number>`count(*)::int` })
    .from(applications)
    .where(eq(applications.userId, userId))
    .groupBy(applications.status);
  const statusCounts: Partial<Record<ApplicationStatus, number>> = {};
  for (const row of byStatus) statusCounts[row.status] = row.n;

  const counters = await getCounters(ctx, userId, {});
  const outcomes = await countOutcomes(db, userId);
  const followUps = await loadFollowUps(ctx, db, userId, now);
  const autoApply = await getAutoApplyState(ctx, userId);
  const latest = await loadLatestSearchRun(db, userId);
  const search =
    latest === null
      ? null
      : {
          status: latest.status,
          openMatches:
            latest.status === 'completed' || latest.status === 'partial'
              ? await countOpenMatches(db, userId, latest.id)
              : 0,
        };

  const plan = planJourney({
    hasUsableCv: onboarding.hasParsedCv && onboarding.activeCvId !== null,
    hasApprovedProfile: onboarding.hasApprovedProfile,
    questionnaireComplete: onboarding.questionnaireComplete,
    statusCounts,
    guided: statusCounts.draft_ready ?? 0,
    preparing: await countPreparing(db, userId),
    followUpsDue: followUps.total,
    autoApplyNeedsRenewal: autoApply.enabled && autoApply.consent?.valid !== true,
    search,
  });

  let applicationId: string | null = null;
  if (plan.count === 1) {
    const statuses = ACTION_STATUSES[plan.action];
    if (statuses !== undefined) applicationId = await firstApplicationIn(db, userId, statuses);
    else if (plan.action === 'record_outcome') applicationId = followUps.items[0]?.applicationId ?? null;
  }
  const nextAction: NextAction = {
    kind: plan.action,
    count: plan.count,
    applicationId,
    searchRunId:
      latest !== null && (plan.action === 'wait_for_search' || plan.action === 'review_matches')
        ? latest.id
        : null,
  };
  return { journeyStep: plan.step, nextAction, counters, outcomes, followUps, autoApply };
}

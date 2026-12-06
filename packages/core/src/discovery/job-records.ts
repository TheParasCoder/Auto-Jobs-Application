// Reads shared by search, job detail and the per-user job actions. Every query that can touch a
// private manual job is scoped by the user id.
import { MAX_BLOCKERS, MAX_JOB_SOURCES } from '@jaa/contracts';
import type {
  ApplicationRef,
  ApplicationStatus,
  AutoEligibility,
  JobDetail,
  JobStatus,
  JobSummary,
  RouteInfo,
  RouteLabel,
} from '@jaa/contracts';
import { applications, canonicalJobs, jobSourceAliases, userJobLinks } from '@jaa/db';
import type { Db } from '@jaa/db';
import { autoEligibility, describeAutoBlocker, effectiveRoute } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';

import type { AppContext } from '../context';
import { evaluatePolicy, loadPolicyFacts } from '../policy';
import type { PolicyFacts } from '../policy';
import { chunked, DISCOVERY_SETTINGS, DISCOVERY_SQL_CHUNK } from './settings';

export type CanonicalJobRow = typeof canonicalJobs.$inferSelect;
export type JobAliasRow = typeof jobSourceAliases.$inferSelect;

export interface JobLink {
  canonicalJobId: string;
  mergedIntoJobId: string | null;
  routeLabel: RouteLabel | null;
  dismissedDuplicateOf: string | null;
}

/** The part of an alias the rules read. */
export interface JobAliasRef {
  canonicalJobId: string;
  provider: JobAliasRow['provider'];
  tenant: string;
  sourceJobId: string;
  missingSince: Date | null;
}

export interface JobApplication {
  id: string;
  canonicalJobId: string;
  status: ApplicationStatus;
  submittedAt: Date | null;
  manualReportedAt: Date | null;
}

/** Shared feed jobs, and the user's own manual imports. Nobody else's private job ever matches. */
export function jobVisibleTo(userId: string) {
  return or(isNull(canonicalJobs.ownerUserId), eq(canonicalJobs.ownerUserId, userId));
}

/**
 * The status as of `now`. Staleness is a matter of time, so it is derived from `last_seen_at` instead
 * of waiting for the next sweep to write it. A manual entry has no source that could list it again.
 */
export function effectiveJobStatus(
  job: Pick<CanonicalJobRow, 'sourceKind' | 'status' | 'lastSeenAt'>,
  now: Date,
): JobStatus {
  if (job.sourceKind === 'manual') return 'active';
  if (job.status === 'expired') return 'expired';
  return now.getTime() - job.lastSeenAt.getTime() > DISCOVERY_SETTINGS.freshnessWindowMs ? 'stale' : 'active';
}

export function isJobFresh(job: Pick<CanonicalJobRow, 'lastSeenAt'>, now: Date): boolean {
  return now.getTime() - job.lastSeenAt.getTime() <= DISCOVERY_SETTINGS.freshnessWindowMs;
}

/** The route from source metadata or the integration, before any label of the candidate. */
export function sourceRouteOf(job: Pick<CanonicalJobRow, 'routeType' | 'routeEvidence'>): RouteInfo {
  return { type: job.routeType, evidence: job.routeEvidence };
}

export function toJobSummary(job: CanonicalJobRow, label: RouteLabel | null, now: Date): JobSummary {
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    locationText: job.locationText,
    city: job.city,
    country: job.country,
    workMode: job.workMode,
    employmentType: job.employmentType,
    compensation: job.compensation,
    route: effectiveRoute(sourceRouteOf(job), label),
    status: effectiveJobStatus(job, now),
    sourceKind: job.sourceKind,
    publishedAt: job.publishedAt?.toISOString() ?? null,
    lastSeenAt: job.lastSeenAt.toISOString(),
  };
}

/** The job, if this user may see it. Another user's private job is `not_found`, like a job that does not exist. */
export async function loadVisibleJob(db: Db, userId: string, jobId: string): Promise<CanonicalJobRow> {
  const [row] = await db
    .select()
    .from(canonicalJobs)
    .where(and(eq(canonicalJobs.id, jobId), jobVisibleTo(userId)))
    .limit(1);
  if (row === undefined) throw new AppError('not_found', 'This job was not found.');
  return row;
}

export async function loadVisibleJobs(
  db: Db,
  userId: string,
  jobIds: readonly string[],
): Promise<Map<string, CanonicalJobRow>> {
  const out = new Map<string, CanonicalJobRow>();
  for (const ids of chunked([...new Set(jobIds)], DISCOVERY_SQL_CHUNK)) {
    const rows = await db
      .select()
      .from(canonicalJobs)
      .where(and(inArray(canonicalJobs.id, ids), jobVisibleTo(userId)));
    for (const row of rows) out.set(row.id, row);
  }
  return out;
}

const LINK_COLUMNS = {
  canonicalJobId: userJobLinks.canonicalJobId,
  mergedIntoJobId: userJobLinks.mergedIntoJobId,
  routeLabel: userJobLinks.routeLabel,
  dismissedDuplicateOf: userJobLinks.dismissedDuplicateOf,
};

/** The user's annotations by job id; all of them when `jobIds` is left out. */
export async function loadJobLinks(
  db: Db,
  userId: string,
  jobIds?: readonly string[],
): Promise<Map<string, JobLink>> {
  const out = new Map<string, JobLink>();
  if (jobIds === undefined) {
    const rows = await db.select(LINK_COLUMNS).from(userJobLinks).where(eq(userJobLinks.userId, userId));
    for (const row of rows) out.set(row.canonicalJobId, row);
    return out;
  }
  for (const ids of chunked([...new Set(jobIds)], DISCOVERY_SQL_CHUNK)) {
    const rows = await db
      .select(LINK_COLUMNS)
      .from(userJobLinks)
      .where(and(eq(userJobLinks.userId, userId), inArray(userJobLinks.canonicalJobId, ids)));
    for (const row of rows) out.set(row.canonicalJobId, row);
  }
  return out;
}

/** Jobs this user merged into each of the given jobs (target id -> merged job ids). */
export async function loadMergedInto(
  db: Db,
  userId: string,
  targetIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const ids of chunked([...new Set(targetIds)], DISCOVERY_SQL_CHUNK)) {
    const rows = await db
      .select({ source: userJobLinks.canonicalJobId, target: userJobLinks.mergedIntoJobId })
      .from(userJobLinks)
      .where(and(eq(userJobLinks.userId, userId), inArray(userJobLinks.mergedIntoJobId, ids)));
    for (const row of rows) {
      if (row.target === null) continue;
      const list = out.get(row.target);
      if (list === undefined) out.set(row.target, [row.source]);
      else list.push(row.source);
    }
  }
  return out;
}

export async function loadAliasRefs(db: Db, jobIds: readonly string[]): Promise<Map<string, JobAliasRef[]>> {
  const out = new Map<string, JobAliasRef[]>();
  for (const ids of chunked([...new Set(jobIds)], DISCOVERY_SQL_CHUNK)) {
    const rows = await db
      .select({
        canonicalJobId: jobSourceAliases.canonicalJobId,
        provider: jobSourceAliases.provider,
        tenant: jobSourceAliases.tenant,
        sourceJobId: jobSourceAliases.sourceJobId,
        missingSince: jobSourceAliases.missingSince,
      })
      .from(jobSourceAliases)
      .where(inArray(jobSourceAliases.canonicalJobId, ids))
      .orderBy(asc(jobSourceAliases.createdAt), asc(jobSourceAliases.id));
    for (const row of rows) {
      const list = out.get(row.canonicalJobId);
      if (list === undefined) out.set(row.canonicalJobId, [row]);
      else list.push(row);
    }
  }
  return out;
}

/**
 * Postings behind each job as this user counts them: the job's own aliases plus those of the jobs
 * the user merged into it.
 */
export async function countAliases(
  db: Db,
  userId: string,
  jobIds: readonly string[],
): Promise<Map<string, number>> {
  const merged = await loadMergedInto(db, userId, jobIds);
  const aliases = await loadAliasRefs(db, [...jobIds, ...[...merged.values()].flat()]);
  const out = new Map<string, number>();
  for (const id of jobIds) {
    let count = aliases.get(id)?.length ?? 0;
    for (const source of merged.get(id) ?? []) count += aliases.get(source)?.length ?? 0;
    out.set(id, count);
  }
  return out;
}

/** The user's applications by canonical job id. */
export async function loadJobApplications(
  db: Db,
  userId: string,
  jobIds: readonly string[],
): Promise<Map<string, JobApplication>> {
  const out = new Map<string, JobApplication>();
  for (const ids of chunked([...new Set(jobIds)], DISCOVERY_SQL_CHUNK)) {
    const rows = await db
      .select({
        id: applications.id,
        canonicalJobId: applications.canonicalJobId,
        status: applications.status,
        submittedAt: applications.submittedAt,
        manualReportedAt: applications.manualReportedAt,
      })
      .from(applications)
      .where(and(eq(applications.userId, userId), inArray(applications.canonicalJobId, ids)));
    for (const row of rows) out.set(row.canonicalJobId, row);
  }
  return out;
}

export function toApplicationRef(application: JobApplication | null | undefined): ApplicationRef | null {
  return application === null || application === undefined
    ? null
    : { id: application.id, status: application.status };
}

/**
 * Can this JOB enter auto-apply at all? Decided by the effective policy and the job's own facts
 * (verified route, grants, kill switches, freshness, an existing submission), never by the score and
 * never by a label of the candidate. What the application still needs (a ready draft, a parsed CV)
 * is the application's business and is not asked here, so a fresh search result can be eligible.
 */
export function jobAutoEligibility(
  ctx: Pick<AppContext, 'providers'>,
  facts: PolicyFacts,
  input: {
    job: CanonicalJobRow;
    aliases: readonly JobAliasRef[];
    application: JobApplication | null;
  },
  now: Date,
): AutoEligibility {
  const { job, aliases, application } = input;
  const live = aliases.filter((alias) => alias.missingSince === null);
  const canSubmit = (alias: JobAliasRef): boolean =>
    ctx.providers.get(alias.provider)?.capabilities.includes('submit') ?? false;
  const source = live.find(canSubmit) ?? live[0] ?? aliases[0];
  const decide = (capability: 'submit' | 'readQuestions' | 'reconcile') =>
    source === undefined
      ? ({ capability, allowed: false, reason: 'capability_not_supported' } as const)
      : evaluatePolicy(ctx, facts, { provider: source.provider, tenant: source.tenant, capability });
  const result = autoEligibility({
    // The application side is assumed ready: only job and policy blockers can come out.
    status: 'draft_ready',
    draft: { requiredNeedsReview: 0 },
    cv: { status: 'parsed' },
    route: sourceRouteOf(job),
    capabilities: {
      submit: decide('submit'),
      readQuestions: decide('readQuestions'),
      reconcile: decide('reconcile'),
    },
    job: { status: effectiveJobStatus(job, now), fresh: isJobFresh(job, now) },
    hasReceipt:
      application !== null && (application.status === 'submitted' || application.submittedAt !== null),
    hasManualReport:
      application !== null &&
      (application.status === 'submitted_manual' || application.manualReportedAt !== null),
  });
  return {
    eligible: result.eligible,
    blockers: result.blockers.slice(0, MAX_BLOCKERS).map((blocker) => describeAutoBlocker(blocker)),
  };
}

/** `JobDetail` for a job the caller has already checked the user may see. */
export async function buildJobDetail(
  ctx: AppContext,
  db: Db,
  userId: string,
  job: CanonicalJobRow,
): Promise<JobDetail> {
  const now = ctx.clock.now();
  const link = (await loadJobLinks(db, userId, [job.id])).get(job.id) ?? null;
  const aliases = await db
    .select()
    .from(jobSourceAliases)
    .where(eq(jobSourceAliases.canonicalJobId, job.id))
    .orderBy(asc(jobSourceAliases.createdAt), asc(jobSourceAliases.id))
    .limit(MAX_JOB_SOURCES);
  const application = (await loadJobApplications(db, userId, [job.id])).get(job.id) ?? null;
  const facts = await loadPolicyFacts(db, ctx);
  return {
    ...toJobSummary(job, link?.routeLabel ?? null, now),
    descriptionText: job.descriptionText,
    originalUrl: job.originalUrl,
    applyUrl: job.applyUrl,
    requisitionId: job.requisitionId,
    sourceRoute: sourceRouteOf(job),
    routeLabel: link?.routeLabel ?? null,
    sources: aliases.map((alias) => ({
      provider: alias.provider,
      tenant: alias.tenant,
      sourceJobId: alias.sourceJobId,
      boardId: alias.boardId,
      url: alias.canonicalUrl,
      lastSeenAt: alias.lastSeenAt.toISOString(),
    })),
    firstSeenAt: job.firstSeenAt.toISOString(),
    missingSince: job.missingSince?.toISOString() ?? null,
    expiredAt: job.expiredAt?.toISOString() ?? null,
    mergedIntoJobId: link?.mergedIntoJobId ?? null,
    application: toApplicationRef(application),
    autoEligibility: jobAutoEligibility(ctx, facts, { job, aliases, application }, now),
  };
}

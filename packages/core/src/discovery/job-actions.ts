// Job detail and the per-user job actions: manual import, route label, merge, unmerge, dismiss.
// None of them changes shared job data: everything a user decides lives in user_job_links.
import type { JobDetail, JobImportManualBody, MatchResult, PortalId, RouteLabel } from '@jaa/contracts';
import {
  applications,
  canonicalJobs,
  isUniqueViolation,
  jobSourceAliases,
  searchResults,
  searchRuns,
  userJobLinks,
} from '@jaa/db';
import type { Db } from '@jaa/db';
import {
  assessUrl,
  canonicalizeUrl,
  describeUrlRejection,
  normalizeCompany,
  normalizeTitle,
  normalizeWhitespace,
  parseLocations,
} from '@jaa/domain';
import { AppError, randomId, sha256Hex, stableHash } from '@jaa/platform';
import { getPortal, portalForUrl } from '@jaa/providers';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { AppContext } from '../context';
import { loadCandidateInputs } from './candidate';
import { buildJobDetail, loadJobLinks, loadVisibleJob } from './job-records';
import { createRunScorer } from './scoring';
import { DISCOVERY_SETTINGS } from './settings';

const MANUAL_PROVIDER = 'manual';
const MERGE_CHAIN_LIMIT = 8;
const COUNTRY_CODE = /^[A-Z]{2}$/;

/** `jobGet` */
export async function getJobDetail(ctx: AppContext, userId: string, jobId: string): Promise<JobDetail> {
  const job = await loadVisibleJob(ctx.db, userId, jobId);
  return buildJobDetail(ctx, ctx.db, userId, job);
}

/** Creates or updates the user's annotation row for a job. */
async function upsertLink(
  db: Db,
  userId: string,
  jobId: string,
  values: Partial<
    Pick<
      typeof userJobLinks.$inferInsert,
      'mergedIntoJobId' | 'routeLabel' | 'routeLabelledAt' | 'dismissedDuplicateOf'
    >
  >,
  now: Date,
): Promise<void> {
  await db
    .insert(userJobLinks)
    .values({ userId, canonicalJobId: jobId, ...values, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [userJobLinks.userId, userJobLinks.canonicalJobId],
      set: { ...values, updatedAt: now },
    });
}

function manualRouteDetail(portal: PortalId | null): string {
  const name = portal === null ? null : (getPortal(portal)?.name ?? null);
  return name === null
    ? 'Manual entry. How you apply for this job has not been verified.'
    : `Manual entry from a ${name} link. How you apply for this job has not been verified.`;
}

/**
 * `jobImportManual`: stores a posting the candidate found themselves. The link must pass `assessUrl`
 * and is never fetched. The job is private to this user, is never feed-verified and starts with an
 * unknown route; the candidate's own route label is kept as their label, not as evidence. Importing
 * the same link again returns the job that already exists.
 */
export async function importManualJob(
  ctx: AppContext,
  userId: string,
  body: JobImportManualBody,
): Promise<JobDetail> {
  const assessed = assessUrl(body.url);
  if (!assessed.ok) {
    throw new AppError('url_rejected', describeUrlRejection(assessed.reason), {
      details: { reason: assessed.reason },
    });
  }
  const title = normalizeWhitespace(body.title);
  const company = normalizeWhitespace(body.company);
  if (title === '' || company === '') {
    throw new AppError('validation_failed', 'Enter the job title and the company.', {
      details: { part: 'body', issues: [{ path: title === '' ? 'title' : 'company', code: 'required' }] },
    });
  }
  const locationText = body.locationText === undefined ? '' : normalizeWhitespace(body.locationText);
  const descriptionText = (body.descriptionText ?? '').replace(/\r\n?/g, '\n').trim();
  const canonicalUrl = canonicalizeUrl(assessed.url) ?? assessed.url;
  const sourceJobId = sha256Hex(canonicalUrl);
  const portal = body.portal ?? portalForUrl(assessed.url);
  const place =
    locationText === ''
      ? undefined
      : parseLocations(locationText).find((l) => l.country !== null || l.city !== null);
  const country = place?.country ?? null;
  const now = ctx.clock.now();

  const findExisting = async (db: Db): Promise<string | null> => {
    const [alias] = await db
      .select({ jobId: jobSourceAliases.canonicalJobId })
      .from(jobSourceAliases)
      .where(
        and(
          eq(jobSourceAliases.provider, MANUAL_PROVIDER),
          // The tenant of a manual alias is its owner: the same link imported by two users is two jobs.
          eq(jobSourceAliases.tenant, userId),
          eq(jobSourceAliases.sourceJobId, sourceJobId),
        ),
      )
      .limit(1);
    return alias?.jobId ?? null;
  };

  const create = (): Promise<string> =>
    ctx.db.transaction(async (tx) => {
      const existing = await findExisting(tx);
      if (existing !== null) {
        if (body.routeLabel !== undefined) {
          await upsertLink(tx, userId, existing, { routeLabel: body.routeLabel, routeLabelledAt: now }, now);
        }
        return existing;
      }
      const [held] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(canonicalJobs)
        .where(eq(canonicalJobs.ownerUserId, userId));
      if ((held?.count ?? 0) >= DISCOVERY_SETTINGS.maxManualJobsPerUser) {
        throw new AppError('conflict', 'You have reached the limit of manual entries.', {
          details: { limit: DISCOVERY_SETTINGS.maxManualJobsPerUser },
        });
      }
      const jobId = randomId();
      await tx.insert(canonicalJobs).values({
        id: jobId,
        ownerUserId: userId,
        sourceKind: 'manual',
        company,
        companyNorm: normalizeCompany(company),
        title,
        titleNorm: normalizeTitle(title),
        locationText: locationText === '' ? null : locationText,
        city: place?.city ?? null,
        country: country !== null && COUNTRY_CODE.test(country) ? country : null,
        workMode: null,
        employmentType: null,
        descriptionText,
        compensation: null,
        requisitionId: null,
        routeType: 'unknown',
        routeEvidence: { source: 'none', detail: manualRouteDetail(portal) },
        originalUrl: assessed.url,
        applyUrl: null,
        status: 'active',
        postingRevision: stableHash({ title, company, locationText, descriptionText, url: canonicalUrl }),
        firstSeenAt: now,
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(jobSourceAliases).values({
        canonicalJobId: jobId,
        boardId: null,
        provider: MANUAL_PROVIDER,
        tenant: userId,
        sourceJobId,
        canonicalUrl,
        urlHash: sha256Hex(`url:${canonicalUrl}`),
        requisitionKey: null,
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      });
      if (body.routeLabel !== undefined) {
        await upsertLink(tx, userId, jobId, { routeLabel: body.routeLabel, routeLabelledAt: now }, now);
      }
      return jobId;
    });

  let jobId: string;
  try {
    jobId = await create();
  } catch (error) {
    // Two imports of the same link at once: the second finds what the first created.
    if (!isUniqueViolation(error)) throw error;
    const existing = await findExisting(ctx.db);
    if (existing === null) throw error;
    jobId = existing;
  }
  return getJobDetail(ctx, userId, jobId);
}

/**
 * `jobSetRouteLabel`: the candidate's own label for how one applies. It moves the job in or out of
 * the Easy / on-site filter and is shown as their label; it is never route evidence for auto-apply.
 */
export async function setJobRouteLabel(
  ctx: AppContext,
  userId: string,
  jobId: string,
  label: RouteLabel | null,
): Promise<JobDetail> {
  const job = await loadVisibleJob(ctx.db, userId, jobId);
  const now = ctx.clock.now();
  await upsertLink(
    ctx.db,
    userId,
    job.id,
    { routeLabel: label, routeLabelledAt: label === null ? null : now },
    now,
  );
  return buildJobDetail(ctx, ctx.db, userId, job);
}

/**
 * Once the candidate has answered "is this the same job?", the open question no longer holds the
 * result in review: stored results of `jobId` that point at `otherJobId` are scored again without it.
 */
async function settleDuplicateQuestion(
  ctx: AppContext,
  tx: Db,
  userId: string,
  jobId: string,
  otherJobId: string,
): Promise<void> {
  const rows = await tx
    .select({ id: searchResults.id, runId: searchResults.runId, match: searchResults.match })
    .from(searchResults)
    .where(
      and(
        eq(searchResults.userId, userId),
        eq(searchResults.canonicalJobId, jobId),
        eq(searchResults.probableDuplicateOf, otherJobId),
      ),
    );
  if (rows.length === 0) return;
  const now = ctx.clock.now();
  const job = await loadVisibleJob(tx, userId, jobId);
  const link = (await loadJobLinks(tx, userId, [jobId])).get(jobId) ?? null;
  const inputs = await loadCandidateInputs(tx, userId);
  const runs = await tx
    .select({ id: searchRuns.id, params: searchRuns.params })
    .from(searchRuns)
    .where(
      and(
        eq(searchRuns.userId, userId),
        inArray(
          searchRuns.id,
          rows.map((row) => row.runId),
        ),
      ),
    );
  const paramsByRun = new Map(runs.map((run) => [run.id, run.params]));
  for (const row of rows) {
    const params = paramsByRun.get(row.runId);
    if (params === undefined) continue;
    const rescored = createRunScorer(params, inputs, now).score(job, link, false);
    // Eligibility comes from the policy and did not depend on the question: it is kept as stored.
    const match: MatchResult = {
      ...rescored,
      autoEligible: row.match.autoEligible,
      autoBlockers: row.match.autoBlockers,
    };
    await tx
      .update(searchResults)
      .set({
        match,
        classification: match.classification,
        score: match.score,
        coverage: match.coverage,
        probableDuplicateOf: null,
      })
      .where(and(eq(searchResults.id, row.id), eq(searchResults.userId, userId)));
  }
}

/**
 * `jobMerge`: "these two are the same job, show them as one" for this user only. The merged job
 * disappears from this user's lists and its postings count towards the target. Shared job data and
 * every other user are untouched.
 */
export async function mergeJob(
  ctx: AppContext,
  userId: string,
  jobId: string,
  intoJobId: string,
): Promise<void> {
  if (jobId === intoJobId) {
    throw new AppError('validation_failed', 'A job cannot be merged into itself.', {
      details: { part: 'body', issues: [{ path: 'intoJobId', code: 'same_job' }] },
    });
  }
  await loadVisibleJob(ctx.db, userId, jobId);
  await loadVisibleJob(ctx.db, userId, intoJobId);
  const now = ctx.clock.now();
  await ctx.db.transaction(async (tx) => {
    // Merges stay flat: the target is the end of its own chain, never a job that is itself merged away.
    const links = await loadJobLinks(tx, userId);
    let target = intoJobId;
    for (let hop = 0; hop < MERGE_CHAIN_LIMIT; hop += 1) {
      const next = links.get(target)?.mergedIntoJobId ?? null;
      if (next === null) break;
      target = next;
    }
    if (target === jobId) {
      throw new AppError('conflict', 'These two jobs are already merged the other way round.');
    }
    // One application history per user and job: two histories cannot be folded into one here.
    const histories = await tx
      .select({ jobId: applications.canonicalJobId })
      .from(applications)
      .where(and(eq(applications.userId, userId), inArray(applications.canonicalJobId, [jobId, target])));
    if (histories.length > 1) {
      throw new AppError(
        'conflict',
        'You have an application for each of these jobs, so they stay separate.',
      );
    }
    await upsertLink(tx, userId, jobId, { mergedIntoJobId: target }, now);
    await tx
      .update(userJobLinks)
      .set({ mergedIntoJobId: target, updatedAt: now })
      .where(and(eq(userJobLinks.userId, userId), eq(userJobLinks.mergedIntoJobId, jobId)));
    await settleDuplicateQuestion(ctx, tx, userId, target, jobId);
  });
}

/** `jobUnmerge`: the job is shown on its own again. Not an error when it was not merged. */
export async function unmergeJob(ctx: AppContext, userId: string, jobId: string): Promise<void> {
  await loadVisibleJob(ctx.db, userId, jobId);
  await ctx.db
    .update(userJobLinks)
    .set({ mergedIntoJobId: null, updatedAt: ctx.clock.now() })
    .where(and(eq(userJobLinks.userId, userId), eq(userJobLinks.canonicalJobId, jobId)));
}

/** `jobDismissDuplicate`: "these are not the same job". The pair is not offered for a merge again. */
export async function dismissJobDuplicate(
  ctx: AppContext,
  userId: string,
  jobId: string,
  ofJobId: string,
): Promise<void> {
  if (jobId === ofJobId) {
    throw new AppError('validation_failed', 'A job cannot be a duplicate of itself.', {
      details: { part: 'body', issues: [{ path: 'ofJobId', code: 'same_job' }] },
    });
  }
  await loadVisibleJob(ctx.db, userId, jobId);
  await loadVisibleJob(ctx.db, userId, ofJobId);
  const now = ctx.clock.now();
  await ctx.db.transaction(async (tx) => {
    await upsertLink(tx, userId, jobId, { dismissedDuplicateOf: ofJobId }, now);
    await settleDuplicateQuestion(ctx, tx, userId, jobId, ofJobId);
    await settleDuplicateQuestion(ctx, tx, userId, ofJobId, jobId);
  });
}

// Search runs as the API sees them: start, read, results.
import { MAX_TARGET_TITLES, ZERO_SEARCH_COUNTS } from '@jaa/contracts';
import type {
  RouteFilter,
  SearchCounts,
  SearchLatest,
  SearchParams,
  SearchResult,
  SearchResultsPage,
  SearchResultsQuery,
  SearchRun,
  SearchStartBody,
} from '@jaa/contracts';
import { canonicalJobs, searchResults, searchRuns, sourceBoards, userJobLinks } from '@jaa/db';
import type { Db } from '@jaa/db';
import { effectiveTitles } from '@jaa/domain';
import { AppError, stableHash } from '@jaa/platform';
import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';

import type { AppContext } from '../context';
import { loadPreferences } from '../preferences';
import { assertOnboardingComplete } from '../questionnaire';
import { loadApprovedProfileData } from './candidate';
import {
  countAliases,
  jobVisibleTo,
  loadJobApplications,
  loadJobLinks,
  loadVisibleJobs,
  toApplicationRef,
  toJobSummary,
} from './job-records';

export type SearchRunRow = typeof searchRuns.$inferSelect;

/** A run the same user started with the same parameters this recently is returned instead of a second one. */
const SAME_SEARCH_WINDOW_MS = 10 * 60_000;

const FINISHED_WITH_RESULTS = ['completed', 'partial'] as const;

/**
 * The route type the filters use, in SQL: the candidate's label replaces source metadata but never a
 * route the integration verified. Mirrors `effectiveRoute` of the domain.
 */
const EFFECTIVE_ROUTE_TYPE = sql`case
  when ${userJobLinks.routeLabel} is not null
    and ${canonicalJobs.routeEvidence}->>'source' <> 'integration_verified'
  then ${userJobLinks.routeLabel}
  else ${canonicalJobs.routeType} end`;

/** Result rows of a run as this user sees them now: without jobs merged away, within the route filter. */
function visibleResults(userId: string, runId: string, routeFilter: RouteFilter) {
  return and(
    eq(searchResults.runId, runId),
    eq(searchResults.userId, userId),
    jobVisibleTo(userId),
    isNull(userJobLinks.mergedIntoJobId),
    routeFilter === 'easy_onsite' ? sql`${EFFECTIVE_ROUTE_TYPE} = 'native'` : undefined,
  );
}

const linkOfUser = (userId: string) =>
  and(eq(userJobLinks.canonicalJobId, searchResults.canonicalJobId), eq(userJobLinks.userId, userId));

/**
 * The counters of a finished run under its own route filter, computed from the result rows so they
 * always agree with the list: `ready + needsReview + excluded = uniqueMatches`, and `postingsFound`
 * is the number of source postings behind those matches.
 */
export async function computeRunCounts(
  db: Db,
  userId: string,
  runId: string,
  routeFilter: RouteFilter,
): Promise<SearchCounts> {
  const rows = await db
    .select({ jobId: searchResults.canonicalJobId, classification: searchResults.classification })
    .from(searchResults)
    .innerJoin(canonicalJobs, eq(canonicalJobs.id, searchResults.canonicalJobId))
    .leftJoin(userJobLinks, linkOfUser(userId))
    .where(visibleResults(userId, runId, routeFilter));
  const aliases = await countAliases(
    db,
    userId,
    rows.map((row) => row.jobId),
  );
  const counts: SearchCounts = { ...ZERO_SEARCH_COUNTS };
  for (const row of rows) {
    counts.uniqueMatches += 1;
    counts.postingsFound += aliases.get(row.jobId) ?? 0;
    if (row.classification === 'ready') counts.ready += 1;
    else if (row.classification === 'needs_review') counts.needsReview += 1;
    else counts.excluded += 1;
  }
  return counts;
}

export async function toSearchRun(db: Db, row: SearchRunRow): Promise<SearchRun> {
  const finished = (FINISHED_WITH_RESULTS as readonly string[]).includes(row.status);
  return {
    id: row.id,
    status: row.status,
    params: row.params,
    // Labels and merges made after the run change what the list shows; the counters follow.
    counts: finished ? await computeRunCounts(db, row.userId, row.id, row.params.routeFilter) : row.counts,
    coverage: row.coverage,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    errorCode: row.errorCode,
  };
}

/** The run, if it is this user's. Somebody else's run is `not_found`. */
export async function loadSearchRun(db: Db, userId: string, runId: string): Promise<SearchRunRow> {
  const [row] = await db
    .select()
    .from(searchRuns)
    .where(and(eq(searchRuns.id, runId), eq(searchRuns.userId, userId)))
    .limit(1);
  if (row === undefined) throw new AppError('not_found', 'This search was not found.');
  return row;
}

export async function loadLatestSearchRun(db: Db, userId: string): Promise<SearchRunRow | null> {
  const [row] = await db
    .select()
    .from(searchRuns)
    .where(eq(searchRuns.userId, userId))
    .orderBy(desc(searchRuns.createdAt), desc(searchRuns.id))
    .limit(1);
  return row ?? null;
}

/**
 * `searchStart`: snapshots the effective parameters, creates the run and enqueues `search.execute`
 * in one transaction. Needs completed onboarding. Repeat-safe: the same request again while the
 * first run is still young returns that run.
 */
export async function startSearch(
  ctx: AppContext,
  userId: string,
  body: SearchStartBody,
): Promise<SearchRun> {
  await assertOnboardingComplete(ctx, ctx.db, userId);

  const preferences = await loadPreferences(ctx.db, userId);
  const boardIds = body.boardIds ?? preferences.sources.boardIds;
  if (body.boardIds !== undefined && body.boardIds !== 'all' && body.boardIds.length > 0) {
    const wanted = [...new Set(body.boardIds)];
    const found = await ctx.db
      .select({ id: sourceBoards.id })
      .from(sourceBoards)
      .where(inArray(sourceBoards.id, wanted));
    if (found.length !== wanted.length) {
      throw new AppError('validation_failed', 'One of the selected sources does not exist.', {
        details: { part: 'body', issues: [{ path: 'boardIds', code: 'unknown_board' }] },
      });
    }
  }
  const suggested = effectiveTitles(preferences, await loadApprovedProfileData(ctx.db, userId));
  // Omitted (or nothing usable, e.g. a reset form sending `[]`): the saved wishes and the CV decide.
  const explicitTitles = (body.titles ?? []).map((title) => title.trim()).filter((title) => title !== '');
  const titles = (explicitTitles.length > 0 ? explicitTitles : suggested.titles)
    .map((title) => title.trim())
    .filter((title) => title !== '');
  const params: SearchParams = {
    routeFilter: body.routeFilter ?? preferences.routeFilter,
    boardIds: boardIds === 'all' ? 'all' : [...new Set(boardIds)],
    titles: titles.slice(0, MAX_TARGET_TITLES),
    titlesSource: explicitTitles.length > 0 ? 'explicit' : suggested.source,
    locations: body.locations ?? preferences.locations,
    preferences,
  };

  const now = ctx.clock.now();
  const row = await ctx.db.transaction(async (tx) => {
    const open = await tx
      .select()
      .from(searchRuns)
      .where(and(eq(searchRuns.userId, userId), inArray(searchRuns.status, ['queued', 'running'])))
      .orderBy(desc(searchRuns.createdAt));
    const fingerprint = stableHash(params);
    const same = open.find(
      (run) =>
        now.getTime() - run.createdAt.getTime() <= SAME_SEARCH_WINDOW_MS &&
        stableHash(run.params) === fingerprint,
    );
    if (same !== undefined) return same;

    const [created] = await tx
      .insert(searchRuns)
      .values({
        userId,
        status: 'queued',
        params,
        coverage: [],
        counts: { ...ZERO_SEARCH_COUNTS },
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (created === undefined) throw new AppError('internal_error');
    // No dedupe key: the run was created in this transaction, so this is its only job.
    await ctx.queue.enqueue(tx, { kind: 'search.execute', payload: { runId: created.id } });
    return created;
  });
  return toSearchRun(ctx.db, row);
}

/** `searchGet` */
export async function getSearchRun(ctx: AppContext, userId: string, runId: string): Promise<SearchRun> {
  return toSearchRun(ctx.db, await loadSearchRun(ctx.db, userId, runId));
}

/** `searchLatest` */
export async function getLatestSearchRun(ctx: AppContext, userId: string): Promise<SearchLatest> {
  const row = await loadLatestSearchRun(ctx.db, userId);
  return { run: row === null ? null : await toSearchRun(ctx.db, row) };
}

function encodeCursor(rank: number): string {
  return Buffer.from(JSON.stringify({ r: rank }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): number {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof value === 'object' && value !== null && 'r' in value) {
      const rank = value.r;
      if (typeof rank === 'number' && Number.isSafeInteger(rank) && rank >= 0) return rank;
    }
  } catch {
    // Reported below: a cursor is opaque to the client, so any damage is the same error.
  }
  throw new AppError('validation_failed', 'This page link is not valid. Start again from the first page.', {
    details: { part: 'query', issues: [{ path: 'cursor', code: 'invalid_cursor' }] },
  });
}

/**
 * `searchResults`: best first, filtered by classification and by the route filter (the run's own
 * unless the query names one), using the effective route including the user's label. Jobs the user
 * merged away are not listed; their postings count towards the job they were merged into.
 */
export async function listSearchResults(
  ctx: AppContext,
  userId: string,
  runId: string,
  query: SearchResultsQuery,
): Promise<SearchResultsPage> {
  const run = await loadSearchRun(ctx.db, userId, runId);
  const now = ctx.clock.now();
  const after = query.cursor === undefined ? 0 : decodeCursor(query.cursor);
  const rows = await ctx.db
    .select({
      result: searchResults,
      job: canonicalJobs,
      routeLabel: userJobLinks.routeLabel,
      dismissedDuplicateOf: userJobLinks.dismissedDuplicateOf,
    })
    .from(searchResults)
    .innerJoin(canonicalJobs, eq(canonicalJobs.id, searchResults.canonicalJobId))
    .leftJoin(userJobLinks, linkOfUser(userId))
    .where(
      and(
        visibleResults(userId, run.id, query.route ?? run.params.routeFilter),
        gt(searchResults.rank, after),
        query.classification === undefined
          ? undefined
          : eq(searchResults.classification, query.classification),
      ),
    )
    .orderBy(asc(searchResults.rank))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const jobIds = page.map((row) => row.job.id);

  // The duplicate a result points at is shown only while the question is still open.
  const duplicateIds = page
    .map((row) => row.result.probableDuplicateOf)
    .filter((id): id is string => id !== null);
  const duplicates = await loadVisibleJobs(ctx.db, userId, duplicateIds);
  const duplicateLinks = await loadJobLinks(ctx.db, userId, [...duplicates.keys()]);
  const applications = await loadJobApplications(ctx.db, userId, jobIds);
  const aliasCounts = await countAliases(ctx.db, userId, jobIds);

  const items: SearchResult[] = page.map((row) => {
    const otherId = row.result.probableDuplicateOf;
    const other = otherId === null ? undefined : duplicates.get(otherId);
    const otherLink = otherId === null ? undefined : duplicateLinks.get(otherId);
    const open =
      other !== undefined &&
      row.dismissedDuplicateOf !== otherId &&
      otherLink?.dismissedDuplicateOf !== row.job.id &&
      (otherLink?.mergedIntoJobId ?? null) === null;
    return {
      job: toJobSummary(row.job, row.routeLabel, now),
      match: row.result.match,
      application: toApplicationRef(applications.get(row.job.id)),
      probableDuplicateOf: open ? toJobSummary(other, otherLink?.routeLabel ?? null, now) : null,
      sourceLabel: row.job.sourceKind,
      aliasCount: aliasCounts.get(row.job.id) ?? row.result.aliasCount,
    };
  });
  const last = page.at(-1);
  return {
    items,
    nextCursor: rows.length > query.limit && last !== undefined ? encodeCursor(last.result.rank) : null,
  };
}

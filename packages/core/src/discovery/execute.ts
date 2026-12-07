// search.execute: refresh what is due, match, rank, write results (40-worker section 4).
import { MAX_COVERAGE_ENTRIES, ZERO_SEARCH_COUNTS } from '@jaa/contracts';
import type { MatchResult, SearchCoverage, SearchCoverageEntry, SearchRunStatus } from '@jaa/contracts';
import { canonicalJobs, jobSourceAliases, searchResults, searchRuns } from '@jaa/db';
import type { Db } from '@jaa/db';
import { effectiveRoute, rankResults } from '@jaa/domain';
import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';

import { queueSearchPreparations } from '../auto-apply/prepare';
import type { AppContext } from '../context';
import { evaluatePolicy, loadPolicyFacts } from '../policy';
import { boardCoverage, isBoardDue, loadSelectedBoards, policyBoardOf } from './boards';
import type { SourceBoardRow } from './boards';
import { loadCandidateInputs } from './candidate';
import { applyBoardListing, fetchBoardListing } from './ingest';
import type { BoardRefreshOutcome } from './ingest';
import {
  jobAutoEligibility,
  loadAliasRefs,
  loadJobApplications,
  loadJobLinks,
  loadVisibleJobs,
  sourceRouteOf,
} from './job-records';
import type { CanonicalJobRow, JobAliasRef, JobLink } from './job-records';
import { createRunScorer, probablySameJob } from './scoring';
import { computeRunCounts } from './search';
import { chunked, DISCOVERY_SETTINGS, DISCOVERY_SQL_CHUNK } from './settings';

/** Duplicates are looked for among the matches of one employer; beyond this many the check is skipped. */
const MAX_DUPLICATE_GROUP = 300;
const MERGE_CHAIN_LIMIT = 8;

type CoverageOverride = Omit<SearchCoverageEntry, 'boardId'>;

function coverageOfOutcome(board: SourceBoardRow, outcome: BoardRefreshOutcome): CoverageOverride | null {
  const lastSuccessAt = board.lastRefreshSucceededAt?.toISOString() ?? null;
  if (outcome.status === 'denied') return { state: 'failed', lastSuccessAt, errorCode: outcome.reason };
  if (outcome.status === 'unavailable') return { state: 'failed', lastSuccessAt, errorCode: outcome.code };
  // Everything else is on the board row by now.
  return null;
}

/**
 * Refreshes the selected boards that are due, a few at a time, through the same code path as
 * `feed.refresh`. Listings are fetched side by side but written one after the other. Boards that the
 * time budget does not reach keep whatever data they have; coverage says how old it is.
 */
async function refreshDueBoards(
  ctx: AppContext,
  boards: readonly SourceBoardRow[],
  signal: AbortSignal | undefined,
): Promise<Map<string, CoverageOverride>> {
  const overrides = new Map<string, CoverageOverride>();
  const facts = await loadPolicyFacts(ctx.db, ctx);
  const start = ctx.clock.now();
  const due: SourceBoardRow[] = [];
  for (const board of boards) {
    const decision = evaluatePolicy(ctx, facts, {
      provider: board.provider,
      tenant: board.tenant,
      capability: 'discover',
      board: policyBoardOf(board),
    });
    if (!decision.allowed) {
      overrides.set(board.id, {
        state: 'failed',
        lastSuccessAt: board.lastRefreshSucceededAt?.toISOString() ?? null,
        errorCode: decision.reason,
      });
    } else if (isBoardDue(board, start)) {
      due.push(board);
    }
  }

  const deadline = start.getTime() + DISCOVERY_SETTINGS.searchRefreshBudgetMs;
  let next = 0;
  let writes: Promise<unknown> = Promise.resolve();
  const worker = async (): Promise<void> => {
    for (;;) {
      const board = due[next];
      next += 1;
      if (board === undefined) return;
      if (signal?.aborted === true || ctx.clock.now().getTime() > deadline) return;
      const listing = await fetchBoardListing(ctx, board, signal);
      const write = writes.then(() => applyBoardListing(ctx, listing));
      // One database transaction at a time; a failed write must not block the boards behind it.
      writes = write.catch(() => undefined);
      const override = coverageOfOutcome(board, await write);
      if (override !== null) overrides.set(board.id, override);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(DISCOVERY_SETTINGS.searchRefreshConcurrency, due.length) }, worker),
  );
  return overrides;
}

interface Group {
  job: CanonicalJobRow;
  link: JobLink | null;
  /** Aliases of the job and of everything the user merged into it. */
  aliases: JobAliasRef[];
  memberIds: string[];
}

interface Scored extends Group {
  match: MatchResult;
  probableDuplicateOf: string | null;
}

async function loadSearchJobs(
  db: Db,
  userId: string,
  boardIds: readonly string[],
): Promise<Map<string, CanonicalJobRow>> {
  const jobs = new Map<string, CanonicalJobRow>();
  if (boardIds.length > 0) {
    const listedBySelection = db
      .select({ id: jobSourceAliases.canonicalJobId })
      .from(jobSourceAliases)
      .where(inArray(jobSourceAliases.boardId, [...boardIds]));
    const feed = await db
      .select()
      .from(canonicalJobs)
      .where(
        and(
          eq(canonicalJobs.sourceKind, 'feed'),
          ne(canonicalJobs.status, 'expired'),
          inArray(canonicalJobs.id, listedBySelection),
        ),
      )
      .orderBy(desc(canonicalJobs.lastSeenAt), asc(canonicalJobs.id))
      .limit(DISCOVERY_SETTINGS.maxJobsPerSearch);
    for (const job of feed) jobs.set(job.id, job);
  }
  // The candidate's own manual entries are always part of their search, whatever the source filter.
  const manual = await db
    .select()
    .from(canonicalJobs)
    .where(and(eq(canonicalJobs.ownerUserId, userId), eq(canonicalJobs.sourceKind, 'manual')))
    .orderBy(desc(canonicalJobs.lastSeenAt), asc(canonicalJobs.id))
    .limit(DISCOVERY_SETTINGS.maxManualJobsPerUser);
  for (const job of manual) jobs.set(job.id, job);
  return jobs;
}

/** Applies the user's merges: every merged job is represented by the job it was merged into. */
async function groupByMerge(
  db: Db,
  userId: string,
  jobs: Map<string, CanonicalJobRow>,
  links: ReadonlyMap<string, JobLink>,
): Promise<Group[]> {
  const rootOf = (jobId: string): string => {
    let current = jobId;
    for (let hop = 0; hop < MERGE_CHAIN_LIMIT; hop += 1) {
      const target = links.get(current)?.mergedIntoJobId ?? null;
      if (target === null || target === jobId) break;
      current = target;
    }
    return current;
  };
  // A merge target outside the selected sources still represents its group.
  const absent = [...jobs.keys()].map(rootOf).filter((id) => !jobs.has(id));
  for (const job of (await loadVisibleJobs(db, userId, absent)).values()) {
    if (job.status !== 'expired') jobs.set(job.id, job);
  }

  const members = new Map<string, string[]>();
  for (const jobId of jobs.keys()) {
    const root = rootOf(jobId);
    const key = jobs.has(root) ? root : jobId;
    const list = members.get(key);
    if (list === undefined) members.set(key, [jobId]);
    else list.push(jobId);
  }
  const aliases = await loadAliasRefs(db, [...jobs.keys()]);
  const groups: Group[] = [];
  for (const [rootId, memberIds] of members) {
    const job = jobs.get(rootId);
    if (job === undefined) continue;
    groups.push({
      job,
      link: links.get(rootId) ?? null,
      aliases: memberIds.flatMap((id) => aliases.get(id) ?? []),
      memberIds,
    });
  }
  return groups;
}

function dismissed(a: Scored, b: Scored): boolean {
  return a.link?.dismissedDuplicateOf === b.job.id || b.link?.dismissedDuplicateOf === a.job.id;
}

/**
 * Flags the lower-ranked job of each probable-duplicate pair. Nothing is merged: the candidate decides.
 * `ranked` is best first, so every flag points at a better (or equal) match of the same employer.
 */
function flagProbableDuplicates(ranked: readonly Scored[]): void {
  const byCompany = new Map<string, Scored[]>();
  for (const item of ranked) {
    const earlier = byCompany.get(item.job.companyNorm) ?? [];
    if (earlier.length < MAX_DUPLICATE_GROUP) {
      const twin = earlier.find((other) => !dismissed(other, item) && probablySameJob(other, item));
      if (twin !== undefined) item.probableDuplicateOf = twin.probableDuplicateOf ?? twin.job.id;
    }
    earlier.push(item);
    byCompany.set(item.job.companyNorm, earlier);
  }
}

/**
 * Runs one search. Safe to run again: a finished run is left alone and results are replaced as a
 * whole. Returns the final status, or null when there was nothing to do.
 */
export async function executeSearch(
  ctx: AppContext,
  runId: string,
  options: { signal?: AbortSignal } = {},
): Promise<SearchRunStatus | null> {
  const [run] = await ctx.db.select().from(searchRuns).where(eq(searchRuns.id, runId)).limit(1);
  if (run === undefined || (run.status !== 'queued' && run.status !== 'running')) return null;
  const startedAt = run.startedAt ?? ctx.clock.now();
  await ctx.db
    .update(searchRuns)
    .set({ status: 'running', startedAt, updatedAt: ctx.clock.now() })
    .where(and(eq(searchRuns.id, run.id), inArray(searchRuns.status, ['queued', 'running'])));
  const userId = run.userId;
  const params = run.params;

  // 1. Sources: refresh what is due, then read how current each selected board is.
  const selected = await loadSelectedBoards(ctx.db, params.boardIds);
  const overrides = await refreshDueBoards(ctx, selected, options.signal);
  options.signal?.throwIfAborted();
  const now = ctx.clock.now();
  const boards = await loadSelectedBoards(ctx.db, params.boardIds);
  const coverage: SearchCoverage = boards
    .slice(0, MAX_COVERAGE_ENTRIES)
    .map((board) => ({ boardId: board.id, ...(overrides.get(board.id) ?? boardCoverage(board, now)) }));

  // 2. The candidate (approved data only) and the jobs.
  const inputs = await loadCandidateInputs(ctx.db, userId);
  const scorer = createRunScorer(params, inputs, now);
  const jobs = await loadSearchJobs(
    ctx.db,
    userId,
    boards.map((board) => board.id),
  );
  const manualJobs = [...jobs.values()].filter((job) => job.sourceKind === 'manual').length;
  const links = await loadJobLinks(ctx.db, userId);
  const groups = await groupByMerge(ctx.db, userId, jobs, links);

  // 3. Match, keep what is relevant, rank, flag probable duplicates.
  const relevant: Scored[] = [];
  for (const group of groups) {
    const match = scorer.score(group.job, group.link, false);
    if (match.relevant) relevant.push({ ...group, match, probableDuplicateOf: null });
  }
  const ranked = rankResults(relevant).slice(0, DISCOVERY_SETTINGS.maxResultsPerSearch);
  flagProbableDuplicates(ranked);
  for (const item of ranked) {
    // The open question sends the job to review; the score and so the rank stay as they are.
    if (item.probableDuplicateOf !== null) item.match = scorer.score(item.job, item.link, true);
  }

  // 4. Auto-apply eligibility comes from the policy, never from the score.
  const facts = await loadPolicyFacts(ctx.db, ctx);
  const applications = await loadJobApplications(
    ctx.db,
    userId,
    ranked.flatMap((item) => item.memberIds),
  );
  // With the Auto apply switch on, the best new ready matches get a draft prepared (see below).
  const toPrepare: string[] = [];
  const rows = ranked.map((item, index) => {
    const application =
      applications.get(item.job.id) ??
      item.memberIds.map((id) => applications.get(id)).find((found) => found !== undefined) ??
      null;
    if (
      application === null &&
      item.match.classification === 'ready' &&
      item.probableDuplicateOf === null &&
      (params.routeFilter === 'all' ||
        effectiveRoute(sourceRouteOf(item.job), item.link?.routeLabel ?? null).type === 'native')
    ) {
      toPrepare.push(item.job.id);
    }
    const eligibility = jobAutoEligibility(
      ctx,
      facts,
      { job: item.job, aliases: item.aliases, application },
      now,
    );
    const excluded = item.match.classification === 'excluded';
    const match: MatchResult = {
      ...item.match,
      autoEligible: eligibility.eligible && !excluded,
      autoBlockers: [
        ...(excluded ? ['One of your own rules excludes this job.'] : []),
        ...eligibility.blockers,
      ],
    };
    return {
      runId: run.id,
      userId,
      canonicalJobId: item.job.id,
      rank: index + 1,
      score: match.score,
      coverage: match.coverage,
      classification: match.classification,
      match,
      probableDuplicateOf: item.probableDuplicateOf,
      aliasCount: item.aliases.length,
      createdAt: now,
    };
  });

  // 5. Outcome. Results are still returned when a source failed; the coverage names it.
  const evaluatedBoards = coverage.filter((entry) => entry.lastSuccessAt !== null).length;
  const nothingEvaluated = boards.length > 0 && evaluatedBoards === 0 && manualJobs === 0;
  const degraded = coverage.some((entry) => entry.state !== 'fresh');
  const status: SearchRunStatus = nothingEvaluated ? 'failed' : degraded ? 'partial' : 'completed';

  // Out of time or shutting down: nothing is written, the retry starts from the stored state.
  options.signal?.throwIfAborted();
  let prepared = 0;
  const written = await ctx.db.transaction(async (tx) => {
    // Takes the row lock; a run that somebody else finished meanwhile is left alone.
    const [mine] = await tx
      .update(searchRuns)
      .set({ updatedAt: now })
      .where(and(eq(searchRuns.id, run.id), eq(searchRuns.status, 'running')))
      .returning({ id: searchRuns.id });
    if (mine === undefined) return false;
    await tx.delete(searchResults).where(eq(searchResults.runId, run.id));
    if (status !== 'failed') {
      for (const batch of chunked(rows, DISCOVERY_SQL_CHUNK)) await tx.insert(searchResults).values(batch);
    }
    const counts =
      status === 'failed'
        ? { ...ZERO_SEARCH_COUNTS }
        : await computeRunCounts(tx, userId, run.id, params.routeFilter);
    await tx
      .update(searchRuns)
      .set({
        status,
        coverage,
        counts,
        finishedAt: now,
        errorCode: status === 'failed' ? 'source_unavailable' : null,
        updatedAt: now,
      })
      .where(eq(searchRuns.id, run.id));
    // Same transaction: a crash can never leave results written without their preparations queued.
    if (status !== 'failed') prepared = await queueSearchPreparations(ctx, tx, userId, toPrepare, now);
    return true;
  });
  if (!written) return null;

  ctx.logger.info('search executed', {
    runId: run.id,
    status,
    boards: boards.length,
    boardsNotFresh: coverage.filter((entry) => entry.state !== 'fresh').length,
    jobs: jobs.size,
    results: status === 'failed' ? 0 : rows.length,
    autoPrepared: prepared,
  });
  return status;
}

/** A run whose job gave up for good must not stay "running" in the panel forever. */
export async function failSearchRun(ctx: AppContext, runId: string, errorCode: string): Promise<void> {
  const now = ctx.clock.now();
  await ctx.db
    .update(searchRuns)
    .set({ status: 'failed', errorCode, finishedAt: now, updatedAt: now })
    .where(and(eq(searchRuns.id, runId), inArray(searchRuns.status, ['queued', 'running'])));
}

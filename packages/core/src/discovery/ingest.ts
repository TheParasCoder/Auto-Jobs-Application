// feed.refresh: one board's listing into canonical jobs and aliases (40-worker section 4).
import { PostingSchema } from '@jaa/contracts';
import type { Posting, RouteEvidenceSource, RouteType } from '@jaa/contracts';
import { canonicalJobs, jobSourceAliases, sourceBoards } from '@jaa/db';
import type { Db } from '@jaa/db';
import {
  canonicalizeUrl,
  normalizeCompany,
  normalizeTitle,
  parseLocations,
  reliableIdentityKeys,
  requisitionKey,
  sourceKey,
} from '@jaa/domain';
import type { CapabilityDenyReason } from '@jaa/domain';
import { isAppError, randomId, sha256Hex } from '@jaa/platform';
import { FEED_MAPPING_VERSION } from '@jaa/providers';
import type { BoardRef, DiscoverErrorCode, DiscoverResult } from '@jaa/providers';
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import type { AppContext } from '../context';
import { checkCapability } from '../policy';
import { loadBoard, policyBoardOf } from './boards';
import type { SourceBoardRow } from './boards';
import { chunked, DISCOVERY_SETTINGS, DISCOVERY_SQL_CHUNK } from './settings';

export type BoardRefreshOutcome =
  | { status: 'ok'; postings: number; created: number; merged: number; skipped: number; missing: number }
  | { status: 'not_modified' }
  /** The source answered with an error or not at all. Recorded on the board; no posting was touched. */
  | { status: 'failed'; code: DiscoverErrorCode; retryAfterSeconds: number | null }
  /** The effective policy refuses `discover` for this board. Nothing was requested or recorded. */
  | { status: 'denied'; reason: CapabilityDenyReason }
  /** The adapter refused to run at all (a deployment error, e.g. a fixture endpoint in production). */
  | { status: 'unavailable'; code: string }
  | { status: 'not_found' };

/** What `fetchBoardListing` hands to `applyBoardListing`. */
export type BoardListing =
  | { kind: 'result'; board: SourceBoardRow; result: DiscoverResult }
  | { kind: 'outcome'; outcome: BoardRefreshOutcome };

// Serialises identity resolution across boards: two refreshes that both see a new vacancy must not
// each create a canonical job for it. Transaction-scoped, so it is released on commit or rollback.
// The two-integer form has its own key space; 74110001 is taken by the event-order lock of the schema.
const INGEST_LOCK = sql`select pg_advisory_xact_lock(74110002, 0)`;

const COUNTRY_CODE = /^[A-Z]{2}$/;

/**
 * The ETag to send, or null. A 304 keeps the postings stored under the mapping that received the
 * ETag, so it is sent only while the stored mapping version is the provider layer's current one.
 */
export function usableBoardEtag(board: Pick<SourceBoardRow, 'etag' | 'etagMappingVersion'>): string | null {
  return board.etag !== null && board.etagMappingVersion === FEED_MAPPING_VERSION ? board.etag : null;
}

function boardRefOf(board: SourceBoardRow): BoardRef {
  return {
    id: board.id,
    provider: board.provider,
    tenant: board.tenant,
    companyName: board.companyName,
    region: board.region === 'us' || board.region === 'eu' ? board.region : null,
    etag: usableBoardEtag(board),
  };
}

/**
 * Policy check, then the adapter's `discover`. Touches the database only to note that a refresh
 * started. Never throws for a source failure.
 */
export async function fetchBoardListing(
  ctx: AppContext,
  board: SourceBoardRow,
  signal?: AbortSignal,
): Promise<BoardListing> {
  if (!board.enabled) return { kind: 'outcome', outcome: { status: 'denied', reason: 'board_not_enabled' } };
  const decision = await checkCapability(ctx, ctx.db, {
    provider: board.provider,
    tenant: board.tenant,
    capability: 'discover',
    board: policyBoardOf(board),
  });
  if (!decision.allowed) return { kind: 'outcome', outcome: { status: 'denied', reason: decision.reason } };
  const adapter = ctx.providers.get(board.provider);
  if (adapter?.discover === undefined) {
    return { kind: 'outcome', outcome: { status: 'denied', reason: 'capability_not_supported' } };
  }

  const now = ctx.clock.now();
  await ctx.db
    .update(sourceBoards)
    .set({ lastRefreshStartedAt: now, updatedAt: now })
    .where(eq(sourceBoards.id, board.id));
  try {
    const result = await adapter.discover(
      {
        clock: ctx.clock,
        logger: ctx.logger,
        environment: ctx.providerEnvironment,
        ...(signal === undefined ? {} : { signal }),
      },
      boardRefOf(board),
    );
    return { kind: 'result', board, result };
  } catch (error) {
    // Adapters reject only before any request, when the deployment itself is wrong.
    return {
      kind: 'outcome',
      outcome: { status: 'unavailable', code: isAppError(error) ? error.code : 'internal_error' },
    };
  }
}

// --- Identity ------------------------------------------------------------------------------

interface PostingKeys {
  /** The posting's own page in canonical form: what the source list shows. */
  canonicalUrl: string;
  /** Hash of the first URL identity key (apply link, else the posting page); stored on the alias. */
  urlHash: string;
  /** Hashes of every URL identity key: what other aliases are looked up by. */
  urlHashes: string[];
  requisitionKey: string | null;
}

function keysOf(posting: Posting): PostingKeys {
  const urlKeys = reliableIdentityKeys(posting).filter((key) => key.startsWith('url:'));
  const urlHashes = urlKeys.map((key) => sha256Hex(key));
  return {
    canonicalUrl: canonicalizeUrl(posting.originalUrl) ?? posting.originalUrl,
    // A posting without a usable link gets a hash nothing else can share.
    urlHash: urlHashes[0] ?? sha256Hex(sourceKey(posting)),
    urlHashes,
    requisitionKey: requisitionKey(posting.company, posting.requisitionId),
  };
}

/** How strong the evidence behind a route is: the strongest one decides the canonical job's content. */
function routeRank(type: RouteType, source: RouteEvidenceSource): number {
  if (type === 'native') return source === 'integration_verified' ? 3 : 2;
  return type === 'external' ? 1 : 0;
}

function contentOf(posting: Posting, now: Date) {
  const place =
    posting.locationText === null
      ? undefined
      : parseLocations(posting.locationText).find((l) => l.country !== null || l.city !== null);
  const country = place?.country ?? null;
  return {
    company: posting.company,
    companyNorm: normalizeCompany(posting.company),
    title: posting.title,
    titleNorm: normalizeTitle(posting.title),
    locationText: posting.locationText,
    city: place?.city ?? null,
    country: country !== null && COUNTRY_CODE.test(country) ? country : null,
    workMode: posting.workMode,
    employmentType: posting.employmentType,
    descriptionText: posting.descriptionText,
    compensation: posting.compensation,
    requisitionId: posting.requisitionId,
    routeType: posting.route.type,
    routeEvidence: posting.route.evidence,
    originalUrl: posting.originalUrl,
    applyUrl: posting.applyUrl,
    postingRevision: posting.revision,
    publishedAt: posting.publishedAt === null ? null : new Date(posting.publishedAt),
    updatedAt: now,
  };
}

interface AliasState {
  id: string;
  provider: string;
  tenant: string;
  sourceJobId: string;
  missing: boolean;
}

interface JobState {
  id: string;
  routeType: RouteType;
  routeSource: RouteEvidenceSource;
  originalUrl: string;
  postingRevision: string;
  firstSeenAt: Date;
  aliases: AliasState[];
}

interface IngestStats {
  created: number;
  merged: number;
}

/**
 * One transaction: every posting of the batch ends up as an alias of exactly one canonical job, found
 * by reliable identity (source id, canonical URL, requisition id + company) or created.
 */
async function ingestBatch(
  tx: Db,
  board: SourceBoardRow,
  postings: readonly Posting[],
  now: Date,
  stats: IngestStats,
): Promise<void> {
  await tx.execute(INGEST_LOCK);
  const keys = new Map(postings.map((posting) => [posting.sourceJobId, keysOf(posting)]));

  const known = await tx
    .select({
      id: jobSourceAliases.id,
      canonicalJobId: jobSourceAliases.canonicalJobId,
      sourceJobId: jobSourceAliases.sourceJobId,
      canonicalUrl: jobSourceAliases.canonicalUrl,
      urlHash: jobSourceAliases.urlHash,
      requisitionKey: jobSourceAliases.requisitionKey,
    })
    .from(jobSourceAliases)
    .where(
      and(
        eq(jobSourceAliases.provider, board.provider),
        eq(jobSourceAliases.tenant, board.tenant),
        inArray(
          jobSourceAliases.sourceJobId,
          postings.map((posting) => posting.sourceJobId),
        ),
      ),
    );
  const knownBySourceId = new Map(known.map((alias) => [alias.sourceJobId, alias]));

  // Aliases of other postings that share a reliable identity key with a posting that is new here.
  // Private manual imports never take part: they belong to one user.
  const newPostings = postings.filter((posting) => !knownBySourceId.has(posting.sourceJobId));
  const hashes = [...new Set(newPostings.flatMap((p) => keys.get(p.sourceJobId)?.urlHashes ?? []))];
  const requisitions = [
    ...new Set(
      newPostings
        .map((p) => keys.get(p.sourceJobId)?.requisitionKey ?? null)
        .filter((key): key is string => key !== null),
    ),
  ];
  const identityMatch = or(
    hashes.length > 0 ? inArray(jobSourceAliases.urlHash, hashes) : undefined,
    requisitions.length > 0 ? inArray(jobSourceAliases.requisitionKey, requisitions) : undefined,
  );
  const related =
    identityMatch === undefined
      ? []
      : await tx
          .select({
            canonicalJobId: jobSourceAliases.canonicalJobId,
            urlHash: jobSourceAliases.urlHash,
            requisitionKey: jobSourceAliases.requisitionKey,
          })
          .from(jobSourceAliases)
          .innerJoin(canonicalJobs, eq(canonicalJobs.id, jobSourceAliases.canonicalJobId))
          .where(and(eq(canonicalJobs.sourceKind, 'feed'), identityMatch));

  const jobsByKey = new Map<string, Set<string>>();
  const indexKey = (key: string, jobId: string): void => {
    const set = jobsByKey.get(key);
    if (set === undefined) jobsByKey.set(key, new Set([jobId]));
    else set.add(jobId);
  };
  for (const alias of related) {
    indexKey(`u:${alias.urlHash}`, alias.canonicalJobId);
    if (alias.requisitionKey !== null) indexKey(`r:${alias.requisitionKey}`, alias.canonicalJobId);
  }

  const jobIds = [...new Set([...known, ...related].map((alias) => alias.canonicalJobId))];
  const states = new Map<string, JobState>();
  if (jobIds.length > 0) {
    const jobRows = await tx
      .select({
        id: canonicalJobs.id,
        routeType: canonicalJobs.routeType,
        routeEvidence: canonicalJobs.routeEvidence,
        originalUrl: canonicalJobs.originalUrl,
        postingRevision: canonicalJobs.postingRevision,
        firstSeenAt: canonicalJobs.firstSeenAt,
      })
      .from(canonicalJobs)
      .where(inArray(canonicalJobs.id, jobIds));
    for (const row of jobRows) {
      states.set(row.id, {
        id: row.id,
        routeType: row.routeType,
        routeSource: row.routeEvidence.source,
        originalUrl: row.originalUrl,
        postingRevision: row.postingRevision,
        firstSeenAt: row.firstSeenAt,
        aliases: [],
      });
    }
    const aliasRows = await tx
      .select({
        id: jobSourceAliases.id,
        canonicalJobId: jobSourceAliases.canonicalJobId,
        provider: jobSourceAliases.provider,
        tenant: jobSourceAliases.tenant,
        sourceJobId: jobSourceAliases.sourceJobId,
        missingSince: jobSourceAliases.missingSince,
      })
      .from(jobSourceAliases)
      .where(inArray(jobSourceAliases.canonicalJobId, jobIds));
    for (const row of aliasRows) {
      states.get(row.canonicalJobId)?.aliases.push({
        id: row.id,
        provider: row.provider,
        tenant: row.tenant,
        sourceJobId: row.sourceJobId,
        missing: row.missingSince !== null,
      });
    }
  }

  const newJobs = new Map<string, typeof canonicalJobs.$inferInsert>();
  const contentUpdates = new Map<string, ReturnType<typeof contentOf>>();
  const newAliases: (typeof jobSourceAliases.$inferInsert)[] = [];
  const seenAliasIds: string[] = [];

  /**
   * A job's content follows one of its sources: the only live one, a source with stronger route
   * evidence, or the source that supplied the content before. A second source of equal standing
   * never overwrites it, so the content cannot flip between two boards on every refresh.
   */
  const offerContent = (job: JobState, posting: Posting, aliasId: string | null): void => {
    const others = job.aliases.filter((alias) => alias.id !== aliasId);
    const take =
      others.every((alias) => alias.missing) ||
      routeRank(posting.route.type, posting.route.evidence.source) >
        routeRank(job.routeType, job.routeSource) ||
      posting.originalUrl === job.originalUrl;
    if (!take) return;
    const unchanged =
      job.postingRevision === posting.revision &&
      job.routeType === posting.route.type &&
      job.routeSource === posting.route.evidence.source &&
      job.originalUrl === posting.originalUrl;
    if (unchanged) return;
    const content = contentOf(posting, now);
    job.routeType = content.routeType;
    job.routeSource = content.routeEvidence.source;
    job.originalUrl = content.originalUrl;
    job.postingRevision = content.postingRevision;
    const pending = newJobs.get(job.id);
    if (pending !== undefined) newJobs.set(job.id, { ...pending, ...content });
    else contentUpdates.set(job.id, content);
  };

  for (const posting of postings) {
    const own = keys.get(posting.sourceJobId);
    if (own === undefined) continue;
    const alias = knownBySourceId.get(posting.sourceJobId);
    if (alias !== undefined) {
      seenAliasIds.push(alias.id);
      const job = states.get(alias.canonicalJobId);
      if (job === undefined) continue;
      const state = job.aliases.find((entry) => entry.id === alias.id);
      if (state !== undefined) state.missing = false;
      if (
        alias.canonicalUrl !== own.canonicalUrl ||
        alias.urlHash !== own.urlHash ||
        alias.requisitionKey !== own.requisitionKey
      ) {
        await tx
          .update(jobSourceAliases)
          .set({ canonicalUrl: own.canonicalUrl, urlHash: own.urlHash, requisitionKey: own.requisitionKey })
          .where(eq(jobSourceAliases.id, alias.id));
      }
      offerContent(job, posting, alias.id);
      continue;
    }

    const matches = new Set<string>();
    for (const hash of own.urlHashes) for (const id of jobsByKey.get(`u:${hash}`) ?? []) matches.add(id);
    if (own.requisitionKey !== null) {
      for (const id of jobsByKey.get(`r:${own.requisitionKey}`) ?? []) matches.add(id);
    }
    // Two different postings of one board are two vacancies, whatever link they share.
    const target = [...matches]
      .map((id) => states.get(id))
      .filter((job): job is JobState => job !== undefined)
      .filter((job) => !job.aliases.some((a) => a.provider === board.provider && a.tenant === board.tenant))
      .sort(
        (a, b) =>
          a.firstSeenAt.getTime() - b.firstSeenAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )[0];

    let job: JobState;
    if (target === undefined) {
      const content = contentOf(posting, now);
      job = {
        id: randomId(),
        routeType: content.routeType,
        routeSource: content.routeEvidence.source,
        originalUrl: content.originalUrl,
        postingRevision: content.postingRevision,
        firstSeenAt: now,
        aliases: [],
      };
      states.set(job.id, job);
      newJobs.set(job.id, {
        ...content,
        id: job.id,
        ownerUserId: null,
        sourceKind: 'feed',
        status: 'active',
        firstSeenAt: now,
        lastSeenAt: now,
        createdAt: now,
      });
      stats.created += 1;
    } else {
      job = target;
      offerContent(job, posting, null);
      stats.merged += 1;
    }
    const aliasId = randomId();
    job.aliases.push({
      id: aliasId,
      provider: board.provider,
      tenant: board.tenant,
      sourceJobId: posting.sourceJobId,
      missing: false,
    });
    indexKey(`u:${own.urlHash}`, job.id);
    if (own.requisitionKey !== null) indexKey(`r:${own.requisitionKey}`, job.id);
    newAliases.push({
      id: aliasId,
      canonicalJobId: job.id,
      boardId: board.id,
      provider: board.provider,
      tenant: board.tenant,
      sourceJobId: posting.sourceJobId,
      canonicalUrl: own.canonicalUrl,
      urlHash: own.urlHash,
      requisitionKey: own.requisitionKey,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  for (const rows of chunked([...newJobs.values()], DISCOVERY_SQL_CHUNK)) {
    await tx.insert(canonicalJobs).values(rows);
  }
  for (const rows of chunked(newAliases, DISCOVERY_SQL_CHUNK)) {
    await tx.insert(jobSourceAliases).values(rows);
  }
  for (const [jobId, content] of contentUpdates) {
    await tx.update(canonicalJobs).set(content).where(eq(canonicalJobs.id, jobId));
  }
  if (seenAliasIds.length > 0) {
    await tx
      .update(jobSourceAliases)
      .set({
        boardId: board.id,
        lastSeenAt: now,
        missingSince: null,
        successfulRefreshesWhileMissing: 0,
        updatedAt: now,
      })
      .where(inArray(jobSourceAliases.id, seenAliasIds));
  }
}

// --- Bookkeeping after a successful refresh -------------------------------------------------

const ofBoard = (board: SourceBoardRow) =>
  and(eq(jobSourceAliases.provider, board.provider), eq(jobSourceAliases.tenant, board.tenant));

/**
 * Derives each affected canonical job from its aliases: last seen, missing since (only when every
 * source lost it), and the status. A job expires only when every alias has been missing for the
 * grace window AND through enough successful refreshes; a job that is listed again comes back.
 */
async function recomputeJobsOfBoard(tx: Db, board: SourceBoardRow, now: Date): Promise<void> {
  const nowIso = now.toISOString();
  const graceCutoff = new Date(now.getTime() - DISCOVERY_SETTINGS.expiryGraceMs).toISOString();
  const staleBefore = new Date(now.getTime() - DISCOVERY_SETTINGS.freshnessWindowMs).toISOString();
  await tx.execute(sql`
    update canonical_jobs as j
    set last_seen_at = s.last_seen,
        missing_since = s.missing_since,
        status = case when s.all_expired then 'expired'
                      when s.last_seen < ${staleBefore}::timestamptz then 'stale'
                      else 'active' end,
        expired_at = case when s.all_expired then coalesce(j.expired_at, ${nowIso}::timestamptz) else null end,
        updated_at = ${nowIso}::timestamptz
    from (
      select a.canonical_job_id,
             max(a.last_seen_at) as last_seen,
             case when bool_or(a.missing_since is null) then null else max(a.missing_since) end as missing_since,
             bool_and(
               a.missing_since is not null
               and a.missing_since <= ${graceCutoff}::timestamptz
               and a.successful_refreshes_while_missing >= ${DISCOVERY_SETTINGS.expiryMinSuccessfulRefreshes}
             ) as all_expired
      from job_source_aliases a
      where a.canonical_job_id in (
        select b.canonical_job_id from job_source_aliases b
        where b.provider = ${board.provider} and b.tenant = ${board.tenant}
      )
      group by a.canonical_job_id
    ) as s
    where j.id = s.canonical_job_id and j.source_kind = 'feed'
  `);
}

/**
 * Closes a successful refresh. `seen` = the source job ids of the listing (usable and skipped ones),
 * or null when the source said "not modified" (the listing is the one of the last successful
 * refresh). `complete` = false when some skipped items could not be named: then nothing absent from
 * `seen` can be told apart from an unnamed skipped item, and no alias is marked missing.
 */
async function completeRefresh(
  tx: Db,
  board: SourceBoardRow,
  seen: ReadonlySet<string> | null,
  etag: string | null | undefined,
  now: Date,
  complete = true,
): Promise<number> {
  await tx.execute(INGEST_LOCK);
  const stillMissing = {
    missingSince: sql`coalesce(${jobSourceAliases.missingSince}, ${now.toISOString()}::timestamptz)`,
    successfulRefreshesWhileMissing: sql`${jobSourceAliases.successfulRefreshesWhileMissing} + 1`,
    updatedAt: now,
  };
  let missing: number;
  if (seen === null) {
    // Unchanged listing: what was listed is still listed, what was missing is missing once more.
    const counted = await tx
      .update(jobSourceAliases)
      .set(stillMissing)
      .where(and(ofBoard(board), isNotNull(jobSourceAliases.missingSince)))
      .returning({ id: jobSourceAliases.id });
    missing = counted.length;
    await tx
      .update(jobSourceAliases)
      .set({ lastSeenAt: now, updatedAt: now })
      .where(and(ofBoard(board), isNull(jobSourceAliases.missingSince)));
  } else if (!complete) {
    missing = 0;
  } else {
    const aliases = await tx
      .select({ id: jobSourceAliases.id, sourceJobId: jobSourceAliases.sourceJobId })
      .from(jobSourceAliases)
      .where(ofBoard(board));
    const absent = aliases.filter((alias) => !seen.has(alias.sourceJobId)).map((alias) => alias.id);
    missing = absent.length;
    for (const ids of chunked(absent, DISCOVERY_SQL_CHUNK)) {
      await tx.update(jobSourceAliases).set(stillMissing).where(inArray(jobSourceAliases.id, ids));
    }
  }

  await recomputeJobsOfBoard(tx, board, now);

  const [listed] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(jobSourceAliases)
    .where(and(ofBoard(board), isNull(jobSourceAliases.missingSince)));
  await tx
    .update(sourceBoards)
    .set({
      lastRefreshSucceededAt: now,
      lastErrorCode: null,
      consecutiveFailures: 0,
      successfulRefreshes: sql`${sourceBoards.successfulRefreshes} + 1`,
      postingCount: listed?.count ?? 0,
      // The version of the mapping the ETag belongs to is stored with it (see `usableBoardEtag`).
      ...(etag === undefined
        ? {}
        : { etag, etagMappingVersion: etag === null ? null : FEED_MAPPING_VERSION }),
      updatedAt: now,
    })
    .where(eq(sourceBoards.id, board.id));
  return missing;
}

/** Only postings that are really of this board and still pass the contract are ingested. */
function acceptablePostings(board: SourceBoardRow, postings: readonly Posting[]): Posting[] {
  const accepted = new Map<string, Posting>();
  for (const candidate of postings) {
    const parsed = PostingSchema.safeParse(candidate);
    if (!parsed.success) continue;
    const posting = parsed.data;
    if (posting.provider !== board.provider || posting.tenant !== board.tenant) continue;
    if (!accepted.has(posting.sourceJobId)) accepted.set(posting.sourceJobId, posting);
  }
  return [...accepted.values()];
}

/**
 * The source ids a successful listing names: the accepted postings, the items the adapter skipped and
 * could name (`skippedIds`), and postings this service refused but whose id is readable. `complete` is
 * false when some skipped item has no id: the listing cannot then prove that anything is gone.
 */
export function listedSourceIds(
  accepted: readonly Posting[],
  result: Extract<DiscoverResult, { status: 'ok' }>,
): { ids: Set<string>; complete: boolean } {
  const ids = new Set(accepted.map((posting) => posting.sourceJobId));
  for (const id of result.skippedIds ?? []) if (typeof id === 'string' && id !== '') ids.add(id);
  let unnamed = Math.max(0, result.skipped - (result.skippedIds?.length ?? 0));
  for (const candidate of result.postings) {
    const id = (candidate as { sourceJobId?: unknown } | null)?.sourceJobId;
    if (typeof id === 'string' && id !== '') ids.add(id);
    else unnamed += 1;
  }
  return { ids, complete: unnamed === 0 };
}

/** Writes what `fetchBoardListing` brought back. A failure changes the board's coverage and nothing else. */
export async function applyBoardListing(
  ctx: AppContext,
  listing: BoardListing,
): Promise<BoardRefreshOutcome> {
  if (listing.kind === 'outcome') return listing.outcome;
  const { board, result } = listing;
  const now = ctx.clock.now();

  if (result.status === 'error') {
    await ctx.db
      .update(sourceBoards)
      .set({
        lastRefreshFailedAt: now,
        lastErrorCode: result.code,
        consecutiveFailures: sql`${sourceBoards.consecutiveFailures} + 1`,
        updatedAt: now,
      })
      .where(eq(sourceBoards.id, board.id));
    ctx.logger.warn('feed refresh failed', {
      boardId: board.id,
      provider: board.provider,
      code: result.code,
    });
    return { status: 'failed', code: result.code, retryAfterSeconds: result.retryAfterSeconds };
  }

  if (result.status === 'not_modified') {
    await ctx.db.transaction((tx) => completeRefresh(tx, board, null, undefined, now));
    return { status: 'not_modified' };
  }

  const postings = acceptablePostings(board, result.postings);
  const stats: IngestStats = { created: 0, merged: 0 };
  for (const batch of chunked(postings, DISCOVERY_SETTINGS.ingestBatchSize)) {
    await ctx.db.transaction((tx) => ingestBatch(tx, board, batch, now, stats));
  }
  // Only now, with the listing stored, may absent postings be counted as missing. A posting the
  // adapter or this service could not use is still LISTED: it must not go missing (and expire) for that.
  const listed = listedSourceIds(postings, result);
  // An ETag is kept only for a listing that was used in full: a 304 must never pin a partial parse.
  const etag = listed.complete && postings.length === result.postings.length ? result.etag : null;
  const missing = await ctx.db.transaction((tx) =>
    completeRefresh(tx, board, listed.ids, etag, now, listed.complete),
  );
  const outcome: BoardRefreshOutcome = {
    status: 'ok',
    postings: postings.length,
    created: stats.created,
    merged: stats.merged,
    skipped: result.skipped + (result.postings.length - postings.length),
    missing,
  };
  ctx.logger.info('feed refreshed', {
    boardId: board.id,
    provider: board.provider,
    postings: outcome.postings,
    created: outcome.created,
    merged: outcome.merged,
    skipped: outcome.skipped,
    missing: outcome.missing,
  });
  return outcome;
}

/** The whole `feed.refresh` for one board. Safe to run twice and next to a refresh of another board. */
export async function refreshSourceBoard(
  ctx: AppContext,
  boardId: string,
  options: { signal?: AbortSignal } = {},
): Promise<BoardRefreshOutcome> {
  const board = await loadBoard(ctx.db, boardId);
  if (board === null) return { status: 'not_found' };
  return applyBoardListing(ctx, await fetchBoardListing(ctx, board, options.signal));
}

/**
 * Marks shared jobs nobody has listed within the freshness window as `stale` (their board failed or
 * was never asked again). For the maintenance sweep; returns how many jobs changed.
 */
export async function markStaleFeedJobs(ctx: AppContext): Promise<number> {
  const now = ctx.clock.now();
  const staleBefore = new Date(now.getTime() - DISCOVERY_SETTINGS.freshnessWindowMs);
  const rows = await ctx.db
    .update(canonicalJobs)
    .set({ status: 'stale', updatedAt: now })
    .where(
      and(
        eq(canonicalJobs.sourceKind, 'feed'),
        eq(canonicalJobs.status, 'active'),
        sql`${canonicalJobs.lastSeenAt} < ${staleBefore.toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: canonicalJobs.id });
  return rows.length;
}

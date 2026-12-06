import {
  EMPLOYMENT_TYPES,
  JOB_SOURCE_KINDS,
  JOB_STATUSES,
  MATCH_CLASSES,
  PROVIDER_IDS,
  ROUTE_LABELS,
  ROUTE_TYPES,
  SEARCH_RUN_STATUSES,
  WORK_MODES,
} from '@jaa/contracts/enums';
import type {
  MatchResult,
  PostingCompensation,
  RouteEvidence,
  SearchCounts,
  SearchCoverage,
  SearchParams,
} from '@jaa/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { createdAt, oneOf, pk, timestamptz, updatedAt } from './columns';
import { ownerId, users } from './identity';

/** Operator-approved feeds. Nothing is fetched from a board that is not listed and enabled here. */
export const sourceBoards = pgTable(
  'source_boards',
  {
    id: pk(),
    provider: text('provider', { enum: PROVIDER_IDS }).notNull(),
    /** Board token / site / job-board name, as the provider calls it. */
    tenant: text('tenant').notNull(),
    companyName: text('company_name').notNull(),
    region: text('region'),
    enabled: boolean('enabled').notNull().default(false),
    allowedUseNote: text('allowed_use_note').notNull().default(''),
    allowedUseConfirmedAt: timestamptz('allowed_use_confirmed_at'),
    isFixture: boolean('is_fixture').notNull().default(false),
    refreshIntervalSeconds: integer('refresh_interval_seconds').notNull().default(3600),
    lastRefreshStartedAt: timestamptz('last_refresh_started_at'),
    lastRefreshSucceededAt: timestamptz('last_refresh_succeeded_at'),
    lastRefreshFailedAt: timestamptz('last_refresh_failed_at'),
    lastErrorCode: text('last_error_code'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    successfulRefreshes: integer('successful_refreshes').notNull().default(0),
    etag: text('etag'),
    /**
     * The provider layer's `FEED_MAPPING_VERSION` the stored `etag` was received under. A 304 keeps
     * the postings of the mapping that stored the ETag, so the ETag is sent only while this equals
     * the current version. NULL = no ETag, or one stored before the version was recorded.
     */
    etagMappingVersion: integer('etag_mapping_version'),
    postingCount: integer('posting_count').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('source_boards_provider_tenant_uq').on(t.provider, t.tenant),
    check('source_boards_provider_ck', oneOf(t.provider, PROVIDER_IDS)),
    check('source_boards_refresh_interval_seconds_ck', sql`${t.refreshIntervalSeconds} > 0`),
  ],
);

/**
 * One row per real-world job. `owner_user_id` NULL = shared feed job; set = a candidate's private
 * manual import, which no other user may ever see and which is deleted with the account.
 *
 * The database guards that (0001): the owner never changes (`canonical_jobs_owner_immutable_ck`), and
 * an application, a user-job link or a search result of another user cannot point at a private job
 * (`<table>_job_visible_fk`, reported as a foreign-key violation).
 */
export const canonicalJobs = pgTable(
  'canonical_jobs',
  {
    id: pk(),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
    sourceKind: text('source_kind', { enum: JOB_SOURCE_KINDS }).notNull(),
    company: text('company').notNull(),
    companyNorm: text('company_norm').notNull(),
    title: text('title').notNull(),
    titleNorm: text('title_norm').notNull(),
    locationText: text('location_text'),
    city: text('city'),
    country: text('country'),
    workMode: text('work_mode', { enum: WORK_MODES }),
    employmentType: text('employment_type', { enum: EMPLOYMENT_TYPES }),
    descriptionText: text('description_text').notNull(),
    compensation: jsonb('compensation').$type<PostingCompensation>(),
    requisitionId: text('requisition_id'),
    routeType: text('route_type', { enum: ROUTE_TYPES }).notNull(),
    routeEvidence: jsonb('route_evidence').$type<RouteEvidence>().notNull(),
    originalUrl: text('original_url').notNull(),
    applyUrl: text('apply_url'),
    status: text('status', { enum: JOB_STATUSES }).notNull().default('active'),
    postingRevision: text('posting_revision').notNull(),
    firstSeenAt: timestamptz('first_seen_at').notNull(),
    lastSeenAt: timestamptz('last_seen_at').notNull(),
    missingSince: timestamptz('missing_since'),
    expiredAt: timestamptz('expired_at'),
    publishedAt: timestamptz('published_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('canonical_jobs_source_kind_ck', oneOf(t.sourceKind, JOB_SOURCE_KINDS)),
    check('canonical_jobs_work_mode_ck', oneOf(t.workMode, WORK_MODES)),
    check('canonical_jobs_employment_type_ck', oneOf(t.employmentType, EMPLOYMENT_TYPES)),
    check('canonical_jobs_route_type_ck', oneOf(t.routeType, ROUTE_TYPES)),
    check('canonical_jobs_status_ck', oneOf(t.status, JOB_STATUSES)),
    // A manual import always has an owner and a feed job never has one.
    check('canonical_jobs_owner_ck', sql`(${t.sourceKind} = 'manual') = (${t.ownerUserId} is not null)`),
    index('canonical_jobs_status_idx').on(t.status),
    index('canonical_jobs_company_norm_title_norm_idx').on(t.companyNorm, t.titleNorm),
    index('canonical_jobs_owner_user_id_idx').on(t.ownerUserId),
  ],
);

/**
 * Every place a canonical job was seen. (provider, tenant, source_job_id) is the reliable identity of
 * a SHARED feed posting. The aliases of a private manual job live in their owner's own namespace:
 *
 * - `owner_user_id` is maintained by the database (trigger `job_source_aliases_owner`, 0001): it is
 *   always the owner of the canonical job, whatever the insert says. Callers do not set it.
 * - A private alias must use provider `manual` and a shared one must not (`job_source_aliases_owner_ck`),
 *   so a feed refresh that looks a posting up by its provider identity can never find a private job,
 *   and a private job can never be taken for the canonical job of a public posting.
 * - Identity is unique per owner: two candidates importing the same link get two rows and neither
 *   learns about the other.
 */
export const jobSourceAliases = pgTable(
  'job_source_aliases',
  {
    id: pk(),
    canonicalJobId: uuid('canonical_job_id')
      .notNull()
      .references(() => canonicalJobs.id, { onDelete: 'cascade' }),
    boardId: uuid('board_id').references(() => sourceBoards.id, { onDelete: 'set null' }),
    /** NULL = alias of a shared feed job. Written by the database, never by the caller. */
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider', { enum: PROVIDER_IDS }).notNull(),
    tenant: text('tenant').notNull(),
    sourceJobId: text('source_job_id').notNull(),
    canonicalUrl: text('canonical_url').notNull(),
    urlHash: text('url_hash').notNull(),
    /** company_norm + '|' + requisition id */
    requisitionKey: text('requisition_key'),
    lastSeenAt: timestamptz('last_seen_at').notNull(),
    missingSince: timestamptz('missing_since'),
    successfulRefreshesWhileMissing: integer('successful_refreshes_while_missing').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // One index for both namespaces: NULL owners compare equal, so shared identities are unique
    // among themselves and private ones per owner. The name predates the owner column and is kept.
    unique('job_source_aliases_provider_tenant_source_job_id_uq')
      .on(t.provider, t.tenant, t.sourceJobId, t.ownerUserId)
      .nullsNotDistinct(),
    check('job_source_aliases_provider_ck', oneOf(t.provider, PROVIDER_IDS)),
    check('job_source_aliases_owner_ck', sql`(${t.provider} = 'manual') = (${t.ownerUserId} is not null)`),
    index('job_source_aliases_canonical_job_id_idx').on(t.canonicalJobId),
    index('job_source_aliases_board_id_idx').on(t.boardId),
    index('job_source_aliases_url_hash_idx').on(t.urlHash),
    index('job_source_aliases_requisition_key_idx').on(t.requisitionKey),
  ],
);

/** Per-user annotations of a job (merge, route label, dismissed duplicate). They never change the shared job. */
export const userJobLinks = pgTable(
  'user_job_links',
  {
    id: pk(),
    userId: ownerId(),
    canonicalJobId: uuid('canonical_job_id')
      .notNull()
      .references(() => canonicalJobs.id, { onDelete: 'cascade' }),
    mergedIntoJobId: uuid('merged_into_job_id').references(() => canonicalJobs.id, { onDelete: 'set null' }),
    routeLabel: text('route_label', { enum: ROUTE_LABELS }),
    routeLabelledAt: timestamptz('route_labelled_at'),
    dismissedDuplicateOf: uuid('dismissed_duplicate_of'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('user_job_links_user_id_canonical_job_id_uq').on(t.userId, t.canonicalJobId),
    check('user_job_links_route_label_ck', oneOf(t.routeLabel, ROUTE_LABELS)),
    index('user_job_links_canonical_job_id_idx').on(t.canonicalJobId),
    index('user_job_links_merged_into_job_id_idx').on(t.mergedIntoJobId),
  ],
);

export const searchRuns = pgTable(
  'search_runs',
  {
    id: pk(),
    userId: ownerId(),
    status: text('status', { enum: SEARCH_RUN_STATUSES }).notNull().default('queued'),
    /** Snapshot of the preferences, effective titles and filters the run was started with. */
    params: jsonb('params').$type<SearchParams>().notNull(),
    coverage: jsonb('coverage')
      .$type<SearchCoverage>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    counts: jsonb('counts').$type<SearchCounts>().notNull(),
    startedAt: timestamptz('started_at'),
    finishedAt: timestamptz('finished_at'),
    errorCode: text('error_code'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Target of the composite ownership key of search_results.
    unique('search_runs_id_user_id_uq').on(t.id, t.userId),
    check('search_runs_status_ck', oneOf(t.status, SEARCH_RUN_STATUSES)),
    index('search_runs_user_id_created_at_idx').on(t.userId, t.createdAt),
  ],
);

export const searchResults = pgTable(
  'search_results',
  {
    id: pk(),
    runId: uuid('run_id').notNull(),
    userId: ownerId(),
    canonicalJobId: uuid('canonical_job_id')
      .notNull()
      .references(() => canonicalJobs.id, { onDelete: 'cascade' }),
    rank: integer('rank').notNull(),
    score: numeric('score', { precision: 5, scale: 1, mode: 'number' }).notNull(),
    coverage: numeric('coverage', { precision: 4, scale: 3, mode: 'number' }).notNull(),
    classification: text('classification', { enum: MATCH_CLASSES }).notNull(),
    match: jsonb('match').$type<MatchResult>().notNull(),
    probableDuplicateOf: uuid('probable_duplicate_of'),
    aliasCount: integer('alias_count').notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [
    unique('search_results_run_id_canonical_job_id_uq').on(t.runId, t.canonicalJobId),
    foreignKey({
      name: 'search_results_run_id_user_id_fk',
      columns: [t.runId, t.userId],
      foreignColumns: [searchRuns.id, searchRuns.userId],
    }).onDelete('cascade'),
    check('search_results_classification_ck', oneOf(t.classification, MATCH_CLASSES)),
    index('search_results_user_id_idx').on(t.userId),
    index('search_results_run_id_rank_idx').on(t.runId, t.rank),
    index('search_results_canonical_job_id_idx').on(t.canonicalJobId),
  ],
);

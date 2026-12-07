import {
  APPLICATION_MODES,
  APPLICATION_OUTCOMES,
  APPLICATION_STATUSES,
  APP_ENVS,
  ATTEMPT_STATUSES,
  CAPABILITIES,
  CONSENT_KINDS,
  DRAFT_STATUSES,
  EVENT_TYPES,
  KILL_SWITCH_GLOBAL_SCOPE,
  KILL_SWITCH_PROVIDER_PREFIX,
  OPEN_ATTEMPT_STATUSES,
  OPEN_RUN_STATUSES,
  OUTCOME_STATUSES,
  PROVIDER_IDS,
  RUN_EVENT_TYPES,
  RUN_ITEM_STATES,
  RUN_STATUSES,
} from '@jaa/contracts/enums';
import { MAX_OUTCOME_NOTE } from '@jaa/contracts/limits';
import type {
  ConsentChecklist,
  ConsentScope,
  DraftAnswers,
  EventDetail,
  ExpectedFields,
  FormSchema,
  GrantScope,
  ReceiptSummary,
  RulesSnapshot,
} from '@jaa/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { createdAt, literalList, oneOf, pk, timestamptz, updatedAt } from './columns';
import { canonicalJobs } from './discovery';
import { ownerId, users } from './identity';
import { cvAssets, profileRevisions } from './profile';

// OWNERSHIP IS ENFORCED BY THE DATABASE, not only by the queries in @jaa/core.
//
// Every child row carries its own `user_id`, and its reference to a parent is a COMPOSITE foreign key
// `(parent_id, user_id) -> parent (id, user_id)`: a draft, attempt, receipt or event of user B on an
// application of user A cannot be stored. That is why owned parents have a `unique (id, user_id)`.
//
// drizzle-kit cannot express three things, so they live in the hand-written migration
// `migrations/0001_ownership_guards.sql` (kept in step with this file by test/ownership.int.test.ts):
//   - composite keys of NULLABLE references, which need `ON DELETE SET NULL (<column>)`;
//   - triggers: the two parents of an auto_run_item have one owner, a private manual job is only
//     referenced by its owner, the owner of a job never changes;
//   - the trigger that hands out `application_events.seq` in commit order.

/** One history per user and canonical job: the unique constraint is what makes "already applied" reliable. */
export const applications = pgTable(
  'applications',
  {
    id: pk(),
    userId: ownerId(),
    // NO ACTION, not RESTRICT: it is checked at the end of the statement, so deleting a user can remove
    // their private manual jobs and the applications to them together. The retention sweep must skip
    // jobs that have applications. Trigger `applications_job_visible` (0001): never another user's
    // private job.
    canonicalJobId: uuid('canonical_job_id')
      .notNull()
      .references(() => canonicalJobs.id, { onDelete: 'no action' }),
    status: text('status', { enum: APPLICATION_STATUSES }).notNull().default('discovered'),
    statusReason: text('status_reason'),
    mode: text('mode', { enum: APPLICATION_MODES }),
    currentDraftId: uuid('current_draft_id'),
    /** 0001: `(run_id, user_id) -> auto_runs (id, user_id) ON DELETE SET NULL (run_id)`. */
    runId: uuid('run_id'),
    submittedAt: timestamptz('submitted_at'),
    manualReportedAt: timestamptz('manual_reported_at'),
    /**
     * What happened after sending, as the candidate reported it. A field of its own: it never changes
     * `status` and is only ever set on a sent (`submitted`) or applied (`submitted_manual`) application.
     */
    outcome: text('outcome', { enum: APPLICATION_OUTCOMES }),
    outcomeAt: timestamptz('outcome_at'),
    /** The candidate's own short note. Never written to events or logs. */
    outcomeNote: text('outcome_note'),
    /** Optimistic lock: every transition updates `WHERE version = $expected`. */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('applications_user_id_canonical_job_id_uq').on(t.userId, t.canonicalJobId),
    // Target of the composite ownership keys of drafts, attempts, receipts and events.
    unique('applications_id_user_id_uq').on(t.id, t.userId),
    check('applications_status_ck', oneOf(t.status, APPLICATION_STATUSES)),
    check('applications_mode_ck', oneOf(t.mode, APPLICATION_MODES)),
    check('applications_outcome_ck', oneOf(t.outcome, APPLICATION_OUTCOMES)),
    // An outcome has its time, a note needs an outcome, and only a sent or applied application has one.
    check(
      'applications_outcome_shape_ck',
      sql`(${t.outcome} is null) = (${t.outcomeAt} is null) and (${t.outcomeNote} is null or ${t.outcome} is not null) and (${t.outcome} is null or ${t.status} in (${literalList(OUTCOME_STATUSES)}))`,
    ),
    check(
      'applications_outcome_note_ck',
      sql`${t.outcomeNote} is null or char_length(${t.outcomeNote}) <= ${sql.raw(String(MAX_OUTCOME_NOTE))}`,
    ),
    index('applications_user_id_status_idx').on(t.userId, t.status),
    index('applications_canonical_job_id_idx').on(t.canonicalJobId),
    index('applications_run_id_idx').on(t.runId),
  ],
);

export const applicationDrafts = pgTable(
  'application_drafts',
  {
    id: pk(),
    applicationId: uuid('application_id').notNull(),
    userId: ownerId(),
    version: integer('version').notNull(),
    /** 0001 adds `(cv_asset_id, user_id) -> cv_assets (id, user_id) ON DELETE SET NULL (cv_asset_id)`. */
    cvAssetId: uuid('cv_asset_id').references(() => cvAssets.id, { onDelete: 'set null' }),
    /** 0001 adds the same composite key to `profile_revisions (id, user_id)`. */
    profileRevisionId: uuid('profile_revision_id').references(() => profileRevisions.id, {
      onDelete: 'set null',
    }),
    postingRevision: text('posting_revision').notNull(),
    formRevision: text('form_revision'),
    formSchema: jsonb('form_schema').$type<FormSchema>(),
    /** Resolved answers plus the candidate's confirmations. */
    answers: jsonb('answers').$type<DraftAnswers>().notNull(),
    expectedFields: jsonb('expected_fields').$type<ExpectedFields>().notNull(),
    consentChecklist: jsonb('consent_checklist').$type<ConsentChecklist>().notNull(),
    status: text('status', { enum: DRAFT_STATUSES }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('application_drafts_application_id_version_uq').on(t.applicationId, t.version),
    foreignKey({
      name: 'application_drafts_application_id_user_id_fk',
      columns: [t.applicationId, t.userId],
      foreignColumns: [applications.id, applications.userId],
    }).onDelete('cascade'),
    check('application_drafts_status_ck', oneOf(t.status, DRAFT_STATUSES)),
    index('application_drafts_user_id_idx').on(t.userId),
  ],
);

/** What the candidate was shown and agreed to, verbatim scope. Never edited; revoked by timestamp. */
export const consentReceipts = pgTable(
  'consent_receipts',
  {
    id: pk(),
    userId: ownerId(),
    kind: text('kind', { enum: CONSENT_KINDS }).notNull(),
    scope: jsonb('scope').$type<ConsentScope>().notNull(),
    textVersion: text('text_version').notNull(),
    grantedAt: timestamptz('granted_at').notNull(),
    expiresAt: timestamptz('expires_at'),
    revokedAt: timestamptz('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('consent_receipts_id_user_id_uq').on(t.id, t.userId),
    check('consent_receipts_kind_ck', oneOf(t.kind, CONSENT_KINDS)),
    index('consent_receipts_user_id_kind_idx').on(t.userId, t.kind),
  ],
);

export const autoRuns = pgTable(
  'auto_runs',
  {
    id: pk(),
    userId: ownerId(),
    consentReceiptId: uuid('consent_receipt_id').notNull(),
    status: text('status', { enum: RUN_STATUSES }).notNull().default('active'),
    perRunCap: integer('per_run_cap').notNull(),
    perDayCap: integer('per_day_cap').notNull(),
    /** 0001 adds `(cv_asset_id, user_id) -> cv_assets (id, user_id) ON DELETE SET NULL (cv_asset_id)`. */
    cvAssetId: uuid('cv_asset_id').references(() => cvAssets.id, { onDelete: 'set null' }),
    rulesSnapshot: jsonb('rules_snapshot').$type<RulesSnapshot>().notNull(),
    sentCount: integer('sent_count').notNull().default(0),
    expiresAt: timestamptz('expires_at').notNull(),
    pausedAt: timestamptz('paused_at'),
    stoppedAt: timestamptz('stopped_at'),
    completedAt: timestamptz('completed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('auto_runs_one_open_per_user_uq')
      .on(t.userId)
      .where(sql`${t.status} in (${literalList(OPEN_RUN_STATUSES)})`),
    // Target of the composite ownership keys of events, applications and attempts.
    unique('auto_runs_id_user_id_uq').on(t.id, t.userId),
    // A run can only be started with the candidate's OWN consent receipt.
    foreignKey({
      name: 'auto_runs_consent_receipt_id_user_id_fk',
      columns: [t.consentReceiptId, t.userId],
      foreignColumns: [consentReceipts.id, consentReceipts.userId],
    }).onDelete('restrict'),
    check('auto_runs_status_ck', oneOf(t.status, RUN_STATUSES)),
    check('auto_runs_caps_ck', sql`${t.perRunCap} >= 0 and ${t.perDayCap} >= 0`),
    // Backstop for the conditional UPDATE that enforces the cap: the count can never pass it.
    check('auto_runs_sent_count_ck', sql`${t.sentCount} >= 0 and ${t.sentCount} <= ${t.perRunCap}`),
    index('auto_runs_user_id_created_at_idx').on(t.userId, t.createdAt),
    index('auto_runs_consent_receipt_id_idx').on(t.consentReceiptId),
  ],
);

/**
 * The event feed of applications and runs. `seq` is the cursor. Run-level events (run_started, ...)
 * belong to no single application, so `application_id` is NULL for them.
 *
 * `seq` IS HANDED OUT IN COMMIT ORDER PER USER. An identity value alone is taken at insert time, but
 * the row becomes visible at commit: two writers could commit out of order and a reader polling
 * `seq > cursor` in between would skip the lower one for ever. The trigger
 * `application_events_seq_order` (0001) therefore takes a transaction-scoped advisory lock on the
 * user and only then draws the value, so a second writer for the same user waits for the first to
 * commit. Consequences:
 * - `seq` is a cursor WITHIN one user's events: always read with `user_id` (or a `run_id` /
 *   `application_id`, which belong to one user) in the WHERE clause. Across users nothing orders the
 *   commits, so a cursor over the whole table can still skip rows.
 * - Values have gaps.
 * - A transaction that has written an event holds that user's event lock until it ends: write events
 *   late in a transaction and never keep the transaction open across a provider call.
 */
export const applicationEvents = pgTable(
  'application_events',
  {
    id: pk(),
    seq: bigint('seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
    userId: ownerId(),
    applicationId: uuid('application_id'),
    runId: uuid('run_id'),
    type: text('type', { enum: EVENT_TYPES }).notNull(),
    fromStatus: text('from_status', { enum: APPLICATION_STATUSES }),
    toStatus: text('to_status', { enum: APPLICATION_STATUSES }),
    /** Redacted: codes, ids, counts and hostnames only. */
    detail: jsonb('detail')
      .$type<EventDetail>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    at: timestamptz('at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('application_events_seq_uq').on(t.seq),
    foreignKey({
      name: 'application_events_application_id_user_id_fk',
      columns: [t.applicationId, t.userId],
      foreignColumns: [applications.id, applications.userId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'application_events_run_id_user_id_fk',
      columns: [t.runId, t.userId],
      foreignColumns: [autoRuns.id, autoRuns.userId],
    }).onDelete('cascade'),
    check('application_events_type_ck', oneOf(t.type, EVENT_TYPES)),
    check('application_events_from_status_ck', oneOf(t.fromStatus, APPLICATION_STATUSES)),
    check('application_events_to_status_ck', oneOf(t.toStatus, APPLICATION_STATUSES)),
    // The subject follows from the type: a run-level event is about a run and no application; every
    // other event is about an application (and may also name the run it happened in).
    check(
      'application_events_subject_ck',
      sql`case when ${t.type} in (${literalList(RUN_EVENT_TYPES)}) then ${t.runId} is not null and ${t.applicationId} is null else ${t.applicationId} is not null end`,
    ),
    index('application_events_user_id_seq_idx').on(t.userId, t.seq),
    index('application_events_run_id_seq_idx').on(t.runId, t.seq),
    index('application_events_application_id_seq_idx').on(t.applicationId, t.seq),
  ],
);

/**
 * The run and the application of an item belong to one user: enforced by the trigger
 * `auto_run_items_same_owner` (0001), reported as a foreign-key violation named
 * `auto_run_items_same_owner_fk`.
 */
export const autoRunItems = pgTable(
  'auto_run_items',
  {
    id: pk(),
    runId: uuid('run_id')
      .notNull()
      .references(() => autoRuns.id, { onDelete: 'cascade' }),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    state: text('state', { enum: RUN_ITEM_STATES }).notNull().default('pending'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('auto_run_items_run_id_application_id_uq').on(t.runId, t.applicationId),
    check('auto_run_items_state_ck', oneOf(t.state, RUN_ITEM_STATES)),
    index('auto_run_items_application_id_idx').on(t.applicationId),
  ],
);

/**
 * The Auto apply switch, one row per user (none = never touched, off). `consent_receipt_id` names the
 * standing `auto_apply` consent the switch was turned on with; it is kept when the switch is turned
 * off, so turning it on again within its validity needs no second consent.
 */
export const autoApplySettings = pgTable(
  'auto_apply_settings',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(false),
    consentReceiptId: uuid('consent_receipt_id'),
    enabledAt: timestamptz('enabled_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Only the candidate's OWN consent receipt can stand behind their switch.
    foreignKey({
      name: 'auto_apply_settings_consent_receipt_id_user_id_fk',
      columns: [t.consentReceiptId, t.userId],
      foreignColumns: [consentReceipts.id, consentReceipts.userId],
    }).onDelete('cascade'),
  ],
);

/** The per-day cap: `UPDATE ... SET sent_count = sent_count + 1 WHERE sent_count < $cap`. */
export const userDailyCounters = pgTable(
  'user_daily_counters',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** A calendar day as `YYYY-MM-DD`. */
    day: date('day', { mode: 'string' }).notNull(),
    sentCount: integer('sent_count').notNull().default(0),
  },
  (t) => [
    primaryKey({ name: 'user_daily_counters_pk', columns: [t.userId, t.day] }),
    check('user_daily_counters_sent_count_ck', sql`${t.sentCount} >= 0`),
  ],
);

/**
 * One row per try at sending an application. The partial unique index allows at most one attempt
 * that may have reached (or may still reach) the provider: it is what prevents a double send.
 */
export const applicationAttempts = pgTable(
  'application_attempts',
  {
    id: pk(),
    applicationId: uuid('application_id').notNull(),
    userId: ownerId(),
    /** 0001: `(run_id, user_id) -> auto_runs (id, user_id) ON DELETE SET NULL (run_id)`. */
    runId: uuid('run_id'),
    attemptNo: integer('attempt_no').notNull(),
    /** Stable per application: the same value on every attempt. */
    idempotencyKey: text('idempotency_key').notNull(),
    provider: text('provider', { enum: PROVIDER_IDS }).notNull(),
    tenant: text('tenant').notNull(),
    sourceJobId: text('source_job_id').notNull(),
    draftVersion: integer('draft_version').notNull(),
    formRevision: text('form_revision').notNull(),
    status: text('status', { enum: ATTEMPT_STATUSES }).notNull().default('prepared'),
    requestHash: text('request_hash').notNull(),
    preparedAt: timestamptz('prepared_at').notNull(),
    sendingAt: timestamptz('sending_at'),
    finishedAt: timestamptz('finished_at'),
    errorCode: text('error_code'),
    reconcileAttempts: integer('reconcile_attempts').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('application_attempts_application_id_attempt_no_uq').on(t.applicationId, t.attemptNo),
    // Target of the receipt's composite key: a receipt names the application of ITS attempt.
    unique('application_attempts_id_application_id_uq').on(t.id, t.applicationId),
    foreignKey({
      name: 'application_attempts_application_id_user_id_fk',
      columns: [t.applicationId, t.userId],
      foreignColumns: [applications.id, applications.userId],
    }).onDelete('cascade'),
    uniqueIndex('application_attempts_one_open_uq')
      .on(t.applicationId)
      .where(sql`${t.status} in (${literalList(OPEN_ATTEMPT_STATUSES)})`),
    check('application_attempts_status_ck', oneOf(t.status, ATTEMPT_STATUSES)),
    check('application_attempts_provider_ck', oneOf(t.provider, PROVIDER_IDS)),
    index('application_attempts_user_id_idx').on(t.userId),
    index('application_attempts_status_idx').on(t.status),
    index('application_attempts_run_id_idx').on(t.runId),
  ],
);

/** At most one receipt per attempt and per application. The summary holds ids and hashes, no answers. */
export const providerReceipts = pgTable(
  'provider_receipts',
  {
    id: pk(),
    attemptId: uuid('attempt_id').notNull(),
    applicationId: uuid('application_id').notNull(),
    userId: ownerId(),
    provider: text('provider', { enum: PROVIDER_IDS }).notNull(),
    tenant: text('tenant').notNull(),
    providerReceiptId: text('provider_receipt_id').notNull(),
    acceptedAt: timestamptz('accepted_at').notNull(),
    summary: jsonb('summary').$type<ReceiptSummary>().notNull(),
    reconciled: boolean('reconciled').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique('provider_receipts_attempt_id_uq').on(t.attemptId),
    unique('provider_receipts_application_id_uq').on(t.applicationId),
    unique('provider_receipts_provider_tenant_receipt_id_uq').on(t.provider, t.tenant, t.providerReceiptId),
    foreignKey({
      name: 'provider_receipts_attempt_id_application_id_fk',
      columns: [t.attemptId, t.applicationId],
      foreignColumns: [applicationAttempts.id, applicationAttempts.applicationId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'provider_receipts_application_id_user_id_fk',
      columns: [t.applicationId, t.userId],
      foreignColumns: [applications.id, applications.userId],
    }).onDelete('cascade'),
    check('provider_receipts_provider_ck', oneOf(t.provider, PROVIDER_IDS)),
    index('provider_receipts_user_id_idx').on(t.userId),
  ],
);

/** Explicit, tenant-specific permission for a capability. No live grant = the capability is denied. */
export const providerGrants = pgTable(
  'provider_grants',
  {
    id: pk(),
    provider: text('provider', { enum: PROVIDER_IDS }).notNull(),
    tenant: text('tenant').notNull(),
    capability: text('capability', { enum: CAPABILITIES }).notNull(),
    scope: jsonb('scope').$type<GrantScope>().notNull(),
    environment: text('environment', { enum: APP_ENVS }).notNull(),
    isFixture: boolean('is_fixture').notNull().default(false),
    grantedBy: text('granted_by').notNull(),
    evidenceRef: text('evidence_ref').notNull(),
    grantedAt: timestamptz('granted_at').notNull(),
    expiresAt: timestamptz('expires_at'),
    revokedAt: timestamptz('revoked_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('provider_grants_live_uq')
      .on(t.provider, t.tenant, t.capability, t.environment)
      .where(sql`${t.revokedAt} is null`),
    check('provider_grants_provider_ck', oneOf(t.provider, PROVIDER_IDS)),
    check('provider_grants_capability_ck', oneOf(t.capability, CAPABILITIES)),
    check('provider_grants_environment_ck', oneOf(t.environment, APP_ENVS)),
  ],
);

const KILL_SWITCH_SCOPES = [
  KILL_SWITCH_GLOBAL_SCOPE,
  ...PROVIDER_IDS.map((id) => `${KILL_SWITCH_PROVIDER_PREFIX}${id}`),
];

export const killSwitches = pgTable(
  'kill_switches',
  {
    /** `global` or `provider:<id>` */
    scope: text('scope').primaryKey(),
    engaged: boolean('engaged').notNull().default(false),
    reason: text('reason').notNull().default(''),
    updatedBy: text('updated_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('kill_switches_scope_ck', oneOf(t.scope, KILL_SWITCH_SCOPES))],
);

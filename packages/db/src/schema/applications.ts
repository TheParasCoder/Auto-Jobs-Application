import {
  APPLICATION_MODES,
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
  PROVIDER_IDS,
  RUN_ITEM_STATES,
  RUN_STATUSES,
} from '@jaa/contracts/enums';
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

/** One history per user and canonical job: the unique constraint is what makes "already applied" reliable. */
export const applications = pgTable(
  'applications',
  {
    id: pk(),
    userId: ownerId(),
    // NO ACTION, not RESTRICT: it is checked at the end of the statement, so deleting a user can remove
    // their private manual jobs and the applications to them together. The retention sweep must skip
    // jobs that have applications.
    canonicalJobId: uuid('canonical_job_id')
      .notNull()
      .references(() => canonicalJobs.id, { onDelete: 'no action' }),
    status: text('status', { enum: APPLICATION_STATUSES }).notNull().default('discovered'),
    statusReason: text('status_reason'),
    mode: text('mode', { enum: APPLICATION_MODES }),
    currentDraftId: uuid('current_draft_id'),
    runId: uuid('run_id'),
    submittedAt: timestamptz('submitted_at'),
    manualReportedAt: timestamptz('manual_reported_at'),
    /** Optimistic lock: every transition updates `WHERE version = $expected`. */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('applications_user_id_canonical_job_id_uq').on(t.userId, t.canonicalJobId),
    check('applications_status_ck', oneOf(t.status, APPLICATION_STATUSES)),
    check('applications_mode_ck', oneOf(t.mode, APPLICATION_MODES)),
    index('applications_user_id_status_idx').on(t.userId, t.status),
    index('applications_canonical_job_id_idx').on(t.canonicalJobId),
    index('applications_run_id_idx').on(t.runId),
  ],
);

export const applicationDrafts = pgTable(
  'application_drafts',
  {
    id: pk(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    userId: ownerId(),
    version: integer('version').notNull(),
    cvAssetId: uuid('cv_asset_id').references(() => cvAssets.id, { onDelete: 'set null' }),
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
    check('application_drafts_status_ck', oneOf(t.status, DRAFT_STATUSES)),
    index('application_drafts_user_id_idx').on(t.userId),
  ],
);

/**
 * The event feed of applications and runs. `seq` is the cursor. Run-level events (run_started, ...)
 * belong to no single application, so `application_id` is NULL for them.
 */
export const applicationEvents = pgTable(
  'application_events',
  {
    id: pk(),
    seq: bigint('seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
    userId: ownerId(),
    applicationId: uuid('application_id').references(() => applications.id, { onDelete: 'cascade' }),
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
    check('application_events_type_ck', oneOf(t.type, EVENT_TYPES)),
    check('application_events_from_status_ck', oneOf(t.fromStatus, APPLICATION_STATUSES)),
    check('application_events_to_status_ck', oneOf(t.toStatus, APPLICATION_STATUSES)),
    // An event is about an application, a run, or both; never about nothing.
    check('application_events_subject_ck', sql`${t.applicationId} is not null or ${t.runId} is not null`),
    index('application_events_user_id_seq_idx').on(t.userId, t.seq),
    index('application_events_run_id_seq_idx').on(t.runId, t.seq),
    index('application_events_application_id_seq_idx').on(t.applicationId, t.seq),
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
    check('consent_receipts_kind_ck', oneOf(t.kind, CONSENT_KINDS)),
    index('consent_receipts_user_id_kind_idx').on(t.userId, t.kind),
  ],
);

export const autoRuns = pgTable(
  'auto_runs',
  {
    id: pk(),
    userId: ownerId(),
    consentReceiptId: uuid('consent_receipt_id')
      .notNull()
      .references(() => consentReceipts.id, { onDelete: 'restrict' }),
    status: text('status', { enum: RUN_STATUSES }).notNull().default('active'),
    perRunCap: integer('per_run_cap').notNull(),
    perDayCap: integer('per_day_cap').notNull(),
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
    check('auto_runs_status_ck', oneOf(t.status, RUN_STATUSES)),
    check('auto_runs_caps_ck', sql`${t.perRunCap} >= 0 and ${t.perDayCap} >= 0`),
    // Backstop for the conditional UPDATE that enforces the cap: the count can never pass it.
    check('auto_runs_sent_count_ck', sql`${t.sentCount} >= 0 and ${t.sentCount} <= ${t.perRunCap}`),
    index('auto_runs_user_id_created_at_idx').on(t.userId, t.createdAt),
    index('auto_runs_consent_receipt_id_idx').on(t.consentReceiptId),
  ],
);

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
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    userId: ownerId(),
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
    uniqueIndex('application_attempts_one_open_uq')
      .on(t.applicationId)
      .where(sql`${t.status} in (${literalList(OPEN_ATTEMPT_STATUSES)})`),
    check('application_attempts_status_ck', oneOf(t.status, ATTEMPT_STATUSES)),
    check('application_attempts_provider_ck', oneOf(t.provider, PROVIDER_IDS)),
    index('application_attempts_user_id_idx').on(t.userId),
    index('application_attempts_status_idx').on(t.status),
  ],
);

/** At most one receipt per attempt and per application. The summary holds ids and hashes, no answers. */
export const providerReceipts = pgTable(
  'provider_receipts',
  {
    id: pk(),
    attemptId: uuid('attempt_id')
      .notNull()
      .references(() => applicationAttempts.id, { onDelete: 'cascade' }),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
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

import {
  ANSWER_KEYS,
  ANSWER_SOURCES,
  ANSWER_STATES,
  CV_ASSET_STATUSES,
  CV_FILE_TYPES,
  PROFILE_REVISION_STATUSES,
  PROPOSAL_STATUSES,
  REUSE_PERMISSIONS,
} from '@jaa/contracts/enums';
import type {
  AnswerRecord,
  AnswerScope,
  CvScanReport,
  ExtractionWarnings,
  OnboardingFlags,
  Preferences,
  ProfileData,
} from '@jaa/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { createdAt, oneOf, pk, timestamptz, updatedAt } from './columns';
import { ownerId, users } from './identity';

export const cvAssets = pgTable(
  'cv_assets',
  {
    id: pk(),
    userId: ownerId(),
    versionNo: integer('version_no').notNull(),
    originalFilename: text('original_filename').notNull(),
    declaredMime: text('declared_mime').notNull(),
    detectedType: text('detected_type', { enum: CV_FILE_TYPES }).notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    status: text('status', { enum: CV_ASSET_STATUSES }).notNull().default('quarantined'),
    /** A CvRejectReason, a CvManualReason or an error code, depending on `status`. */
    statusReason: text('status_reason'),
    scan: jsonb('scan').$type<CvScanReport>(),
    pageCount: integer('page_count'),
    textChars: integer('text_chars'),
    parsedAt: timestamptz('parsed_at'),
    deletedAt: timestamptz('deleted_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('cv_assets_user_id_version_no_uq').on(t.userId, t.versionNo),
    // Target of the composite ownership keys (see the note at the top of applications.ts).
    unique('cv_assets_id_user_id_uq').on(t.id, t.userId),
    check('cv_assets_detected_type_ck', oneOf(t.detectedType, CV_FILE_TYPES)),
    check('cv_assets_status_ck', oneOf(t.status, CV_ASSET_STATUSES)),
    check('cv_assets_size_bytes_ck', sql`${t.sizeBytes} >= 0`),
  ],
);

/** The parser's proposal for one CV. Data the candidate reviews, never something that is acted on. */
export const cvExtractions = pgTable(
  'cv_extractions',
  {
    id: pk(),
    cvAssetId: uuid('cv_asset_id').notNull(),
    userId: ownerId(),
    parserVersion: text('parser_version').notNull(),
    data: jsonb('data').$type<ProfileData>().notNull(),
    warnings: jsonb('warnings')
      .$type<ExtractionWarnings>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    proposalStatus: text('proposal_status', { enum: PROPOSAL_STATUSES }).notNull().default('pending'),
    resolvedAt: timestamptz('resolved_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('cv_extractions_cv_asset_id_uq').on(t.cvAssetId),
    // The proposal belongs to the owner of the CV it was read from.
    foreignKey({
      name: 'cv_extractions_cv_asset_id_user_id_fk',
      columns: [t.cvAssetId, t.userId],
      foreignColumns: [cvAssets.id, cvAssets.userId],
    }).onDelete('cascade'),
    check('cv_extractions_proposal_status_ck', oneOf(t.proposalStatus, PROPOSAL_STATUSES)),
    index('cv_extractions_user_id_idx').on(t.userId),
  ],
);

export const profileRevisions = pgTable(
  'profile_revisions',
  {
    id: pk(),
    userId: ownerId(),
    revisionNo: integer('revision_no').notNull(),
    status: text('status', { enum: PROFILE_REVISION_STATUSES }).notNull(),
    data: jsonb('data').$type<ProfileData>().notNull(),
    /** 0001 adds `(based_on_cv_asset_id, user_id) -> cv_assets (id, user_id) ON DELETE SET NULL (based_on_cv_asset_id)`. */
    basedOnCvAssetId: uuid('based_on_cv_asset_id').references(() => cvAssets.id, { onDelete: 'set null' }),
    approvedAt: timestamptz('approved_at'),
    /** Optimistic lock for draft edits. */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('profile_revisions_user_id_revision_no_uq').on(t.userId, t.revisionNo),
    unique('profile_revisions_id_user_id_uq').on(t.id, t.userId),
    uniqueIndex('profile_revisions_one_draft_uq')
      .on(t.userId)
      .where(sql`${t.status} = 'draft'`),
    uniqueIndex('profile_revisions_one_approved_uq')
      .on(t.userId)
      .where(sql`${t.status} = 'approved'`),
    check('profile_revisions_status_ck', oneOf(t.status, PROFILE_REVISION_STATUSES)),
  ],
);

export const candidateProfiles = pgTable('candidate_profiles', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** 0001 adds `(active_cv_asset_id, user_id) -> cv_assets (id, user_id) ON DELETE SET NULL (active_cv_asset_id)`. */
  activeCvAssetId: uuid('active_cv_asset_id').references(() => cvAssets.id, { onDelete: 'set null' }),
  questionnaireCompletedAt: timestamptz('questionnaire_completed_at'),
  onboarding: jsonb('onboarding')
    .$type<OnboardingFlags>()
    .notNull()
    .default(sql`'{}'::jsonb`),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const searchPreferences = pgTable('search_preferences', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  data: jsonb('data').$type<Preferences>().notNull(),
  version: integer('version').notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Answers are never edited in place: a new row supersedes the old one, so history stays auditable. */
export const verifiedAnswers = pgTable(
  'verified_answers',
  {
    id: pk(),
    userId: ownerId(),
    key: text('key', { enum: ANSWER_KEYS }).notNull(),
    scope: jsonb('scope').$type<AnswerScope>().notNull(),
    /** sha256 of the canonical scope JSON: what "the same scope" means for the unique index. */
    scopeHash: text('scope_hash').notNull(),
    state: text('state', { enum: ANSWER_STATES }).notNull(),
    value: jsonb('value').$type<NonNullable<AnswerRecord['value']>>(),
    source: text('source', { enum: ANSWER_SOURCES }).notNull(),
    reusePermission: text('reuse_permission', { enum: REUSE_PERMISSIONS }).notNull(),
    approvedAt: timestamptz('approved_at').notNull(),
    expiresAt: timestamptz('expires_at'),
    supersededAt: timestamptz('superseded_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('verified_answers_current_uq')
      .on(t.userId, t.key, t.scopeHash)
      .where(sql`${t.supersededAt} is null`),
    check('verified_answers_key_ck', oneOf(t.key, ANSWER_KEYS)),
    check('verified_answers_state_ck', oneOf(t.state, ANSWER_STATES)),
    check('verified_answers_source_ck', oneOf(t.source, ANSWER_SOURCES)),
    check('verified_answers_reuse_permission_ck', oneOf(t.reusePermission, REUSE_PERMISSIONS)),
    index('verified_answers_user_id_key_idx').on(t.userId, t.key),
  ],
);

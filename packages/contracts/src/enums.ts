// Every enumeration that crosses a boundary. This module imports NOTHING (the extension service
// worker and the route metadata load it without Zod). Pattern: `FOO_BARS` const array + `FooBar` union.

export const API_VERSION = 1;
export const API_VERSION_HEADER = 'X-API-Version';
export const REQUEST_ID_HEADER = 'X-Request-Id';
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
export const API_BASE_PATH = '/v1';

// --- 10-domain section 1 -------------------------------------------------------------------

export const APPLICATION_STATUSES = [
  'discovered',
  'shortlisted',
  'draft_ready',
  'needs_review',
  'queued',
  'submitting',
  'submitted',
  'submitted_manual',
  'skipped',
  'failed_retryable',
  'failed_final',
  'unknown_outcome',
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const ROUTE_TYPES = ['native', 'external', 'unknown'] as const;
export type RouteType = (typeof ROUTE_TYPES)[number];

export const ROUTE_EVIDENCE_SOURCES = [
  'source_metadata',
  'user_label',
  'integration_verified',
  'none',
] as const;
export type RouteEvidenceSource = (typeof ROUTE_EVIDENCE_SOURCES)[number];

export const PROVIDER_IDS = ['greenhouse', 'lever', 'ashby', 'sample_employer', 'manual'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PORTAL_IDS = ['linkedin', 'indeed', 'naukri', 'naukrigulf'] as const;
export type PortalId = (typeof PORTAL_IDS)[number];

export const CAPABILITIES = ['discover', 'readQuestions', 'profileWrite', 'submit', 'reconcile'] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const TRI_STATES = ['yes', 'no', 'conditional', 'prefer_not_to_say', 'unknown'] as const;
export type TriState = (typeof TRI_STATES)[number];

export const WORK_MODES = ['remote', 'hybrid', 'onsite'] as const;
export type WorkMode = (typeof WORK_MODES)[number];

export const EMPLOYMENT_TYPES = [
  'full_time',
  'part_time',
  'contract',
  'temporary',
  'internship',
  'freelance',
] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const PAY_PERIODS = ['hour', 'day', 'week', 'month', 'year'] as const;
export type PayPeriod = (typeof PAY_PERIODS)[number];

export const PAY_BASES = ['gross', 'net'] as const;
export type PayBasis = (typeof PAY_BASES)[number];

export const PAY_COMPONENTS = ['base', 'total'] as const;
export type PayComponent = (typeof PAY_COMPONENTS)[number];

export const PAY_SCALES = ['unit', 'thousand', 'lakh', 'million', 'crore'] as const;
export type PayScale = (typeof PAY_SCALES)[number];

/** Display scale of a number: lakh = 1e5, crore = 1e7. */
export const PAY_SCALE_FACTOR: Readonly<Record<PayScale, number>> = {
  unit: 1,
  thousand: 1_000,
  lakh: 100_000,
  million: 1_000_000,
  crore: 10_000_000,
};

export const COMPENSATION_KINDS = ['current', 'expected'] as const;
export type CompensationKind = (typeof COMPENSATION_KINDS)[number];

export const ANSWER_STATES = ['answered', 'prefer_not_to_say', 'unknown'] as const;
export type AnswerState = (typeof ANSWER_STATES)[number];

export const ANSWER_SOURCES = ['user', 'cv_evidence', 'derived_conversion'] as const;
export type AnswerSource = (typeof ANSWER_SOURCES)[number];

export const REUSE_PERMISSIONS = ['always', 'ask_each_time', 'never'] as const;
export type ReusePermission = (typeof REUSE_PERMISSIONS)[number];

export const CV_ASSET_STATUSES = [
  'quarantined',
  'scanning',
  'parsing',
  'parsed',
  'needs_manual',
  'rejected',
  'failed',
] as const;
export type CvAssetStatus = (typeof CV_ASSET_STATUSES)[number];

export const CV_REJECT_REASONS = [
  'unrecognized_type',
  'too_large',
  'corrupt',
  'encrypted',
  'macro_enabled',
  'suspicious_content',
  'limits_exceeded',
] as const;
export type CvRejectReason = (typeof CV_REJECT_REASONS)[number];

export const CV_MANUAL_REASONS = ['scanned_no_text', 'encrypted', 'unreadable'] as const;
export type CvManualReason = (typeof CV_MANUAL_REASONS)[number];

export const FIELD_ORIGINS = ['extracted', 'user', 'manual'] as const;
export type FieldOrigin = (typeof FIELD_ORIGINS)[number];

export const SEARCH_RUN_STATUSES = ['queued', 'running', 'completed', 'partial', 'failed'] as const;
export type SearchRunStatus = (typeof SEARCH_RUN_STATUSES)[number];

export const MATCH_CLASSES = ['ready', 'needs_review', 'excluded'] as const;
export type MatchClass = (typeof MATCH_CLASSES)[number];

export const COVERAGE_STATES = ['fresh', 'stale', 'failed', 'never'] as const;
export type CoverageState = (typeof COVERAGE_STATES)[number];

export const JOB_STATUSES = ['active', 'stale', 'expired'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const RUN_STATUSES = ['active', 'paused', 'stopping', 'stopped', 'completed', 'expired'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** Run statuses that count as "the user's one open run" (partial unique index in the database). */
export const OPEN_RUN_STATUSES = ['active', 'paused', 'stopping'] as const satisfies readonly RunStatus[];
export type OpenRunStatus = (typeof OPEN_RUN_STATUSES)[number];

export const RUN_ITEM_STATES = ['pending', 'in_flight', 'done', 'review', 'cancelled', 'failed'] as const;
export type RunItemState = (typeof RUN_ITEM_STATES)[number];

export const ATTEMPT_STATUSES = [
  'prepared',
  'sending',
  'accepted',
  'rejected',
  'failed_transport',
  'unknown',
] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

/** Attempt statuses covered by the "one open attempt per application" partial unique index. */
export const OPEN_ATTEMPT_STATUSES = [
  'prepared',
  'sending',
  'unknown',
  'accepted',
] as const satisfies readonly AttemptStatus[];

export const SENSITIVITIES = [
  'none',
  'legal_declaration',
  'background_check',
  'self_identification',
  'work_authorization_attestation',
  'sponsorship_attestation',
  'terms',
] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

export const REVIEW_REASONS = [
  'missing_answer',
  'unknown_semantics',
  'unit_mismatch',
  'currency_mismatch',
  'basis_unspecified',
  'basis_mismatch',
  'kind_mismatch',
  'ambiguous_range',
  'sensitive_confirmation_required',
  'withheld',
  'answer_expired',
  'reuse_not_permitted',
  'condition_unmet',
  'long_answer_review',
  'value_not_in_options',
  'profile_field_missing',
  'cv_not_selected',
] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];

export const APP_ENVS = ['development', 'test', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

// --- Answers (10-domain section 4) ---------------------------------------------------------

export const ANSWER_KEYS = [
  'relocation',
  'compensation.expected',
  'compensation.current',
  'notice_period',
  'earliest_start',
  'experience.total',
  'experience.skill',
  'work_authorization',
  'sponsorship_required',
  'custom',
] as const;
export type AnswerKey = (typeof ANSWER_KEYS)[number];

export const ANSWER_SCOPE_FIELDS = ['country', 'city', 'skillId', 'fingerprint'] as const;
export type AnswerScopeField = (typeof ANSWER_SCOPE_FIELDS)[number];

/** Which scope fields each answer key requires / allows. Any other scope field is invalid. */
export const ANSWER_KEY_SCOPE: Readonly<
  Record<
    AnswerKey,
    { readonly required: readonly AnswerScopeField[]; readonly optional: readonly AnswerScopeField[] }
  >
> = {
  relocation: { required: ['country'], optional: ['city'] },
  'compensation.expected': { required: [], optional: ['country'] },
  'compensation.current': { required: [], optional: ['country'] },
  notice_period: { required: [], optional: [] },
  earliest_start: { required: [], optional: [] },
  'experience.total': { required: [], optional: [] },
  'experience.skill': { required: ['skillId'], optional: [] },
  work_authorization: { required: ['country'], optional: [] },
  sponsorship_required: { required: ['country'], optional: [] },
  custom: { required: ['fingerprint'], optional: [] },
};

export const MONEY_TYPES = ['amount', 'range'] as const;
export type MoneyType = (typeof MONEY_TYPES)[number];

export const QUESTIONNAIRE_ITEM_IDS = [
  'target_titles',
  'target_locations',
  'work_modes',
  'employment_types',
  'relocation',
  'experience_total',
  'compensation_expected',
  'compensation_current',
  'notice_period',
  'earliest_start',
  'work_authorization',
  'sponsorship_required',
] as const;
/** Item ids are one of these, optionally suffixed with `:<scope>` (e.g. `work_authorization:AE`). */
export type QuestionnaireItemKind = (typeof QUESTIONNAIRE_ITEM_IDS)[number];

/** `missing` = nothing recorded yet; the other three mirror AnswerState (a preference value counts as `answered`). */
export const QUESTIONNAIRE_ITEM_STATES = ['answered', 'prefer_not_to_say', 'unknown', 'missing'] as const;
export type QuestionnaireItemState = (typeof QUESTIONNAIRE_ITEM_STATES)[number];

// --- Profile -------------------------------------------------------------------------------

export const LINK_KINDS = ['linkedin', 'github', 'portfolio', 'other'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

export const PROFILE_REVISION_STATUSES = ['draft', 'approved', 'superseded'] as const;
export type ProfileRevisionStatus = (typeof PROFILE_REVISION_STATUSES)[number];

export const PROPOSAL_STATUSES = ['pending', 'applied', 'dismissed'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const CV_FILE_TYPES = ['pdf', 'docx'] as const;
export type CvFileType = (typeof CV_FILE_TYPES)[number];

/** Scalar profile paths a proposal can replace (`profileApplyProposal.takeFields`). */
export const PROFILE_SCALAR_PATHS = [
  'contact.fullName',
  'contact.email',
  'contact.phone',
  'contact.location',
  'headline',
  'summary',
] as const;
export type ProfileScalarPath = (typeof PROFILE_SCALAR_PATHS)[number];

// --- Preferences ---------------------------------------------------------------------------

export const ROUTE_FILTERS = ['easy_onsite', 'all'] as const;
export type RouteFilter = (typeof ROUTE_FILTERS)[number];

export const RANKING_SIGNALS = ['skills', 'title', 'location', 'experience', 'compensation'] as const;
export type RankingSignal = (typeof RANKING_SIGNALS)[number];

// --- Forms (10-domain section 5) -----------------------------------------------------------

export const QUESTION_TYPES = [
  'text',
  'textarea',
  'number',
  'boolean',
  'single_select',
  'multi_select',
  'date',
  'file',
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const TIME_UNITS = ['months', 'years', 'days', 'weeks'] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

export const PROFILE_QUESTION_FIELDS = [
  'fullName',
  'email',
  'phone',
  'location',
  'linkedin',
  'headline',
  'summary',
] as const;
export type ProfileQuestionField = (typeof PROFILE_QUESTION_FIELDS)[number];

export const QUESTION_SEMANTIC_TYPES = ['answer', 'profile', 'cv_file'] as const;
export type QuestionSemanticType = (typeof QUESTION_SEMANTIC_TYPES)[number];

export const RESOLVED_ANSWER_STATUSES = ['resolved', 'omitted', 'needs_review'] as const;
export type ResolvedAnswerStatus = (typeof RESOLVED_ANSWER_STATUSES)[number];

// --- Jobs and discovery --------------------------------------------------------------------

export const JOB_SOURCE_KINDS = ['feed', 'manual'] as const;
export type JobSourceKind = (typeof JOB_SOURCE_KINDS)[number];

/** A candidate's own label for a job's route. Affects the Easy / on-site filter, never auto-submit. */
export const ROUTE_LABELS = ['native', 'external'] as const;
export type RouteLabel = (typeof ROUTE_LABELS)[number];

export const PORTAL_MODES = ['handoff_only'] as const;
export type PortalMode = (typeof PORTAL_MODES)[number];

// --- Applications and runs -----------------------------------------------------------------

export const APPLICATION_MODES = ['manual', 'auto'] as const;
export type ApplicationMode = (typeof APPLICATION_MODES)[number];

export const DRAFT_STATUSES = ['ready', 'needs_review', 'superseded'] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

/** Candidate's decision on an application stuck in `unknown_outcome`. */
export const RECONCILE_RESOLUTIONS = [
  'confirmed_received',
  'not_received_final',
  'not_received_retry',
] as const;
export type ReconcileResolution = (typeof RECONCILE_RESOLUTIONS)[number];

export const COUNTER_BUCKETS = [
  'needs_review',
  'ready',
  'in_progress',
  'confirmed_submitted',
  'manually_reported',
] as const;
export type CounterBucket = (typeof COUNTER_BUCKETS)[number];

/** 10-domain section 8: each application is in at most one counter bucket (`null` = history only). */
export const STATUS_BUCKET: Readonly<Record<ApplicationStatus, CounterBucket | null>> = {
  discovered: null,
  shortlisted: null,
  draft_ready: 'ready',
  needs_review: 'needs_review',
  queued: 'in_progress',
  submitting: 'in_progress',
  submitted: 'confirmed_submitted',
  submitted_manual: 'manually_reported',
  skipped: null,
  failed_retryable: 'in_progress',
  failed_final: null,
  unknown_outcome: 'needs_review',
};

/** The statuses behind each counter bucket (inverse of STATUS_BUCKET). */
export const BUCKET_STATUSES: Readonly<Record<CounterBucket, readonly ApplicationStatus[]>> = {
  needs_review: ['needs_review', 'unknown_outcome'],
  ready: ['draft_ready'],
  in_progress: ['queued', 'submitting', 'failed_retryable'],
  confirmed_submitted: ['submitted'],
  manually_reported: ['submitted_manual'],
};

/**
 * What happened after an application was sent or applied: the candidate's own report, one tap. It is
 * a separate field and never changes the submission status.
 */
export const APPLICATION_OUTCOMES = [
  'heard_back',
  'interview',
  'offer',
  'rejected',
  'no_reply',
  'withdrew',
] as const;
export type ApplicationOutcome = (typeof APPLICATION_OUTCOMES)[number];

/** The statuses in which an outcome can be recorded: sent (receipt on record) or applied by the candidate. */
export const OUTCOME_STATUSES = [
  'submitted',
  'submitted_manual',
] as const satisfies readonly ApplicationStatus[];

/** Days after sending (or applying) without an outcome before an application appears under "Follow up?". */
export const FOLLOW_UP_AFTER_DAYS = 14;

/** The guided journey the Home screen shows, in order. `signin` is only ever shown signed out. */
export const JOURNEY_STEPS = [
  'signin',
  'upload_cv',
  'check_details',
  'job_wishes',
  'find_jobs',
  'apply',
  'track',
  'outcome',
] as const;
export type JourneyStep = (typeof JOURNEY_STEPS)[number];

/** The one big button on Home. See `homeSummary`. */
export const NEXT_ACTION_KINDS = [
  'upload_cv',
  'check_details',
  'set_job_wishes',
  'resolve_unknown',
  'answer_questions',
  'submit_guided',
  'record_outcome',
  'renew_auto_apply',
  'wait_for_search',
  'wait_for_drafts',
  'review_matches',
  'start_search',
] as const;
export type NextActionKind = (typeof NEXT_ACTION_KINDS)[number];

/** Typed event names of the application / run event feeds (`application_events.type`). */
export const APPLICATION_EVENT_TYPES = [
  'status_changed',
  'draft_prepared',
  'answer_confirmed',
  'handoff_opened',
  'manual_reported',
  'manual_reconciled',
  'preflight_blocked',
  'attempt_prepared',
  'attempt_sending',
  'attempt_accepted',
  'attempt_rejected',
  'attempt_not_sent',
  'attempt_ambiguous',
  'reconcile_scheduled',
  'reconcile_accepted',
  'reconcile_not_found',
  'reconcile_unavailable',
  'receipt_stored',
  'run_item_queued',
  'run_item_cancelled',
  'outcome_recorded',
] as const;
export type ApplicationEventType = (typeof APPLICATION_EVENT_TYPES)[number];

/** Run-level events (no single application). They share the feed and cursor with application events. */
export const RUN_EVENT_TYPES = [
  'run_started',
  'run_paused',
  'run_resumed',
  'run_stopping',
  'run_stopped',
  'run_completed',
  'run_expired',
  'run_cap_reached',
] as const;
export type RunEventType = (typeof RUN_EVENT_TYPES)[number];

export type EventType = ApplicationEventType | RunEventType;

// Written out (not spread) so this module stays free of anything a bundler could treat as a side
// effect; a test keeps it equal to the two lists above.
export const EVENT_TYPES = [
  'status_changed',
  'draft_prepared',
  'answer_confirmed',
  'handoff_opened',
  'manual_reported',
  'manual_reconciled',
  'preflight_blocked',
  'attempt_prepared',
  'attempt_sending',
  'attempt_accepted',
  'attempt_rejected',
  'attempt_not_sent',
  'attempt_ambiguous',
  'reconcile_scheduled',
  'reconcile_accepted',
  'reconcile_not_found',
  'reconcile_unavailable',
  'receipt_stored',
  'run_item_queued',
  'run_item_cancelled',
  'outcome_recorded',
  'run_started',
  'run_paused',
  'run_resumed',
  'run_stopping',
  'run_stopped',
  'run_completed',
  'run_expired',
  'run_cap_reached',
] as const satisfies readonly EventType[];

/**
 * `auto_run`: one run with its exact applications. `auto_apply`: the standing agreement behind the
 * Auto apply switch; every run started under it still gets its own `auto_run` receipt.
 */
export const CONSENT_KINDS = ['auto_run', 'profile_write', 'ai_processing', 'auto_apply'] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

// --- Providers (10-domain section 9) -------------------------------------------------------

export const SUBMIT_OUTCOMES = ['accepted', 'rejected', 'not_sent', 'ambiguous'] as const;
export type SubmitOutcome = (typeof SUBMIT_OUTCOMES)[number];

export const SUBMIT_REJECT_CODES = [
  'job_closed',
  'form_changed',
  'validation_failed',
  'unauthorized',
  'rate_limited',
  'other',
] as const;
export type SubmitRejectCode = (typeof SUBMIT_REJECT_CODES)[number];

export const SUBMIT_AMBIGUOUS_REASONS = [
  'timeout',
  'connection_lost',
  'no_acceptance_signal',
  'malformed_response',
] as const;
export type SubmitAmbiguousReason = (typeof SUBMIT_AMBIGUOUS_REASONS)[number];

export const RECONCILE_STATUSES = ['accepted', 'not_found', 'unavailable'] as const;
export type ReconcileStatus = (typeof RECONCILE_STATUSES)[number];

export const KILL_SWITCH_GLOBAL_SCOPE = 'global';
export const KILL_SWITCH_PROVIDER_PREFIX = 'provider:';

// --- Identity ------------------------------------------------------------------------------

export const AUTH_PROVIDERS = ['google', 'dev'] as const;
export type AuthProvider = (typeof AUTH_PROVIDERS)[number];

export const USER_STATUSES = ['active', 'deleting'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const ACCESS_TOKEN_PREFIX = 'jaa_at_';
export const REFRESH_TOKEN_PREFIX = 'jaa_rt_';

/** The exact phrase `accountDelete` requires in its body. */
export const ACCOUNT_DELETE_CONFIRMATION = 'DELETE MY ACCOUNT';

// --- Queue (40-worker section 2) -----------------------------------------------------------

export const JOB_KINDS = [
  'cv.process',
  'feed.refresh',
  'search.execute',
  'application.submit',
  'application.reconcile',
  'storage.purge',
  'maintenance.sweep',
  'application.prepare',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const QUEUE_JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'dead'] as const;
export type QueueJobStatus = (typeof QUEUE_JOB_STATUSES)[number];

// --- Route table vocabulary ----------------------------------------------------------------

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export const ROUTE_AUTHS = ['none', 'session'] as const;
export type RouteAuth = (typeof ROUTE_AUTHS)[number];

export const ROUTE_KINDS = ['json', 'multipart', 'download'] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];

export const IDEMPOTENCY_MODES = ['required', 'none'] as const;
export type IdempotencyMode = (typeof IDEMPOTENCY_MODES)[number];

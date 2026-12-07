import { z } from 'zod';

import {
  MAX_CHECKLIST_ITEMS,
  MAX_EVENT_DETAIL_KEYS,
  MAX_FILENAME_LENGTH,
  MAX_FORM_QUESTIONS,
  MAX_GUIDED_ITEMS,
  MAX_LINE_TEXT,
  MAX_OUTCOME_NOTE,
  MAX_PREPARE_BATCH,
} from '../limits';
import {
  CodeSchema,
  CountSchema,
  EventsQuerySchema,
  ExternalIdSchema,
  HostnameSchema,
  IsoDateTimeSchema,
  PaginationQuerySchema,
  SeqSchema,
  Sha256HexSchema,
  UrlStringSchema,
  UuidSchema,
  VersionSchema,
  eventPageOf,
  pageOf,
} from './common';
import {
  ApplicationModeSchema,
  ApplicationOutcomeSchema,
  ApplicationStatusSchema,
  CounterBucketSchema,
  DraftStatusSchema,
  EventTypeSchema,
  PortalIdSchema,
  ProviderIdSchema,
  ReconcileResolutionSchema,
  ReusePermissionSchema,
  RouteTypeSchema,
} from './enum-schemas';
import {
  QuestionValueSchema,
  FormQuestionSchema,
  FormSchemaSchema,
  ResolvedAnswerSchema,
  RevisionSchema,
} from './forms';
import { AutoEligibilitySchema, JobSummarySchema } from './jobs';
import { ProviderSummarySchema } from './providers';

// --- Application ---------------------------------------------------------------------------

/** One history per user and canonical job. */
export const ApplicationSchema = z.object({
  id: UuidSchema,
  jobId: UuidSchema,
  job: JobSummarySchema,
  status: ApplicationStatusSchema,
  /** Why it is in this status (an ErrorCode-like code such as `form_changed`, `grant_revoked`, `posting_changed`). */
  statusReason: CodeSchema.nullable(),
  /** The counter bucket of `status`; null = history only. */
  bucket: CounterBucketSchema.nullable(),
  mode: ApplicationModeSchema.nullable(),
  currentDraftId: UuidSchema.nullable(),
  runId: UuidSchema.nullable(),
  /** Provider-confirmed submission (a stored receipt exists). */
  submittedAt: IsoDateTimeSchema.nullable(),
  /** The candidate's own report. Always shown differently from a confirmed submission. */
  manualReportedAt: IsoDateTimeSchema.nullable(),
  /**
   * What happened next, as the candidate reported it (`applicationOutcome`). Only ever set on a
   * `submitted` / `submitted_manual` application; it never changes `status`.
   */
  outcome: ApplicationOutcomeSchema.nullable(),
  outcomeAt: IsoDateTimeSchema.nullable(),
  outcomeNote: z.string().max(MAX_OUTCOME_NOTE).nullable(),
  version: VersionSchema,
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type Application = z.infer<typeof ApplicationSchema>;

export const ApplicationCreateBodySchema = z.strictObject({ jobId: UuidSchema });
export type ApplicationCreateBody = z.infer<typeof ApplicationCreateBodySchema>;

export const ApplicationListQuerySchema = PaginationQuerySchema.extend({
  bucket: CounterBucketSchema.optional(),
  status: ApplicationStatusSchema.optional(),
});
export type ApplicationListQuery = z.infer<typeof ApplicationListQuerySchema>;

export const ApplicationPageSchema = pageOf(ApplicationSchema);
export type ApplicationPage = z.infer<typeof ApplicationPageSchema>;

// --- Draft ---------------------------------------------------------------------------------

/** One line of the consent checklist a candidate works through before applying. */
export const ConsentChecklistItemSchema = z.object({
  id: CodeSchema,
  label: z.string().max(MAX_LINE_TEXT),
  required: z.boolean(),
  /** True once the fact behind it holds (CV selected, every required answer confirmed, ...). */
  satisfied: z.boolean(),
});
export type ConsentChecklistItem = z.infer<typeof ConsentChecklistItemSchema>;

export const ConsentChecklistSchema = z.array(ConsentChecklistItemSchema).max(MAX_CHECKLIST_ITEMS);
export type ConsentChecklist = z.infer<typeof ConsentChecklistSchema>;

/** The fields the destination is expected to ask for (`application_drafts.expected_fields`). */
export const ExpectedFieldsSchema = z.array(FormQuestionSchema).max(MAX_FORM_QUESTIONS);
export type ExpectedFields = z.infer<typeof ExpectedFieldsSchema>;

/** A candidate's job-specific confirmation of one answer ("this application only"). */
export const DraftConfirmationSchema = z.object({
  questionId: ExternalIdSchema,
  confirmedAt: IsoDateTimeSchema,
  /** Set when the candidate also saved the (non-sensitive) answer for reuse. */
  savedAnswerId: UuidSchema.nullable(),
});
export type DraftConfirmation = z.infer<typeof DraftConfirmationSchema>;

/** `application_drafts.answers` jsonb: the resolution of every question plus the confirmations. */
export const DraftAnswersSchema = z.object({
  resolved: z.array(ResolvedAnswerSchema).max(MAX_FORM_QUESTIONS),
  confirmations: z.array(DraftConfirmationSchema).max(MAX_FORM_QUESTIONS),
});
export type DraftAnswers = z.infer<typeof DraftAnswersSchema>;

export const SelectedCvSchema = z.object({
  resumeId: UuidSchema,
  filename: z.string().max(MAX_FILENAME_LENGTH),
  versionNo: z.number().int().min(1),
});
export type SelectedCv = z.infer<typeof SelectedCvSchema>;

export const ApplicationDraftSchema = z.object({
  id: UuidSchema,
  version: z.number().int().min(1),
  status: DraftStatusSchema,
  /** `provider_form`: read through the integration. `generic`: the default expected-field list. */
  fieldsSource: z.enum(['provider_form', 'generic']),
  expectedFields: ExpectedFieldsSchema,
  cv: SelectedCvSchema.nullable(),
  profileRevisionId: UuidSchema.nullable(),
  /** One entry per expected field, same order. */
  answers: z.array(ResolvedAnswerSchema).max(MAX_FORM_QUESTIONS),
  confirmations: z.array(DraftConfirmationSchema).max(MAX_FORM_QUESTIONS),
  consentChecklist: ConsentChecklistSchema,
  postingRevision: RevisionSchema,
  formRevision: RevisionSchema.nullable(),
  createdAt: IsoDateTimeSchema,
});
export type ApplicationDraft = z.infer<typeof ApplicationDraftSchema>;

/** `application_drafts.form_schema` jsonb. */
export const DraftFormSchemaSchema = FormSchemaSchema.nullable();

// --- Receipt -------------------------------------------------------------------------------

/** What a receipt stores: ids, hashes and times. No answer values, no CV bytes. */
export const ReceiptSummarySchema = z.object({
  sourceJobId: ExternalIdSchema,
  formRevision: RevisionSchema.nullable(),
  questionIds: z.array(ExternalIdSchema).max(MAX_FORM_QUESTIONS),
  cvAssetId: UuidSchema.nullable(),
  cvSha256: Sha256HexSchema.nullable(),
  /** Redacted facts the provider returned with the receipt. */
  provider: ProviderSummarySchema,
});
export type ReceiptSummary = z.infer<typeof ReceiptSummarySchema>;

export const ReceiptSchema = z.object({
  id: UuidSchema,
  applicationId: UuidSchema,
  provider: ProviderIdSchema,
  tenant: ExternalIdSchema,
  providerReceiptId: ExternalIdSchema,
  acceptedAt: IsoDateTimeSchema,
  /** True when the receipt was found by reconciliation after an ambiguous attempt. */
  reconciled: z.boolean(),
  summary: ReceiptSummarySchema,
});
export type Receipt = z.infer<typeof ReceiptSchema>;

// --- Detail --------------------------------------------------------------------------------

export const ApplicationDetailSchema = ApplicationSchema.extend({
  /** The current draft; null until `applicationPrepareDraft` ran. */
  draft: ApplicationDraftSchema.nullable(),
  autoEligibility: AutoEligibilitySchema,
  /** True while a request to the provider may be in flight ("awaiting confirmation"). */
  inFlight: z.boolean(),
  receipt: ReceiptSchema.nullable(),
});
export type ApplicationDetail = z.infer<typeof ApplicationDetailSchema>;

export const ApplicationPrepareDraftBodySchema = z.strictObject({
  /** Defaults to the active CV. */
  cvAssetId: UuidSchema.optional(),
});
export type ApplicationPrepareDraftBody = z.infer<typeof ApplicationPrepareDraftBodySchema>;

export const ApplicationAnswerBodySchema = z.strictObject({
  value: QuestionValueSchema,
  /** Never honoured for sensitive questions. */
  saveForReuse: z.strictObject({ reusePermission: ReusePermissionSchema }).optional(),
});
export type ApplicationAnswerBody = z.infer<typeof ApplicationAnswerBodySchema>;

/** Where a click will lead, after `assessUrl`. The extension shows `hostname` before opening the tab. */
export const HandoffSchema = z.object({
  url: UrlStringSchema,
  /** Punycode when `idn` is true: what the browser will really open. */
  hostname: HostnameSchema,
  idn: z.boolean(),
  routeType: RouteTypeSchema,
  portal: PortalIdSchema.nullable(),
});
export type Handoff = z.infer<typeof HandoffSchema>;

export const ApplicationReconcileBodySchema = z.strictObject({ resolution: ReconcileResolutionSchema });
export type ApplicationReconcileBody = z.infer<typeof ApplicationReconcileBodySchema>;

// --- Outcome -------------------------------------------------------------------------------

/**
 * `applicationOutcome`: record (or clear, with `null`) what happened after sending. `note` is
 * optional free text; omitted keeps the stored note when the outcome is unchanged, `null` or an
 * empty string clears it.
 */
export const ApplicationOutcomeBodySchema = z.strictObject({
  outcome: ApplicationOutcomeSchema.nullable(),
  note: z.string().max(MAX_OUTCOME_NOTE).nullable().optional(),
});
export type ApplicationOutcomeBody = z.infer<typeof ApplicationOutcomeBodySchema>;

// --- Background preparation ----------------------------------------------------------------

/** `applicationsPrepareBatch`: put these jobs on the list and prepare their drafts in the background. */
export const ApplicationsPrepareBatchBodySchema = z.strictObject({
  jobIds: z.array(UuidSchema).min(1).max(MAX_PREPARE_BATCH),
});
export type ApplicationsPrepareBatchBody = z.infer<typeof ApplicationsPrepareBatchBodySchema>;

export const PrepareBatchItemSchema = z.object({
  jobId: UuidSchema,
  /** Null when the job could not be put on the list (`error` says why). */
  applicationId: UuidSchema.nullable(),
  status: ApplicationStatusSchema.nullable(),
  /** True when a background preparation is waiting or running for it. */
  preparing: z.boolean(),
  /** An ErrorCode-like code (`not_found`, `job_expired`) when the job was not taken. */
  error: CodeSchema.nullable(),
});
export type PrepareBatchItem = z.infer<typeof PrepareBatchItemSchema>;

export const PrepareBatchResultSchema = z.object({
  items: z.array(PrepareBatchItemSchema).max(MAX_PREPARE_BATCH),
  /** How many preparations were newly queued by this call. */
  queued: CountSchema,
});
export type PrepareBatchResult = z.infer<typeof PrepareBatchResultSchema>;

// --- Guided one-by-one mode ----------------------------------------------------------------

/** One application that is ready and needs the candidate to submit it on the employer's or a portal's site. */
export const GuidedItemSchema = z.object({
  application: ApplicationSchema,
  /** Where "Open application page" will lead (same rules as `applicationHandoff`); null when refused. */
  handoff: HandoffSchema.nullable(),
  /** Why there is no handoff (a `url_rejected` reason code). */
  handoffBlockedReason: CodeSchema.nullable(),
  /** Match score of the latest search that found the job, when there is one. */
  score: z.number().min(0).max(100).nullable(),
  /** True when Auto apply could send it instead (with the switch on and a valid consent). */
  autoEligible: z.boolean(),
});
export type GuidedItem = z.infer<typeof GuidedItemSchema>;

export const GuidedQueueSchema = z.object({
  items: z.array(GuidedItemSchema).max(MAX_GUIDED_ITEMS),
  /** Every application waiting in guided mode (the list may hold fewer). */
  total: CountSchema,
});
export type GuidedQueue = z.infer<typeof GuidedQueueSchema>;

// --- Events --------------------------------------------------------------------------------

/** Redacted: codes, ids, counts and hostnames only. */
export const EventDetailSchema = z
  .record(z.string().max(64), z.union([z.string().max(MAX_LINE_TEXT), z.number(), z.boolean(), z.null()]))
  .refine((detail) => Object.keys(detail).length <= MAX_EVENT_DETAIL_KEYS, {
    message: 'Too many detail entries',
  });
export type EventDetail = z.infer<typeof EventDetailSchema>;

const eventShape = {
  /** Feed cursor: pass the last one as `?after=`. */
  seq: SeqSchema,
  runId: UuidSchema.nullable(),
  type: EventTypeSchema,
  fromStatus: ApplicationStatusSchema.nullable(),
  toStatus: ApplicationStatusSchema.nullable(),
  detail: EventDetailSchema,
  at: IsoDateTimeSchema,
};

export const ApplicationEventSchema = z.object({ ...eventShape, applicationId: UuidSchema });
export type ApplicationEvent = z.infer<typeof ApplicationEventSchema>;

export const ApplicationEventsQuerySchema = EventsQuerySchema;
export const ApplicationEventPageSchema = eventPageOf(ApplicationEventSchema);
export type ApplicationEventPage = z.infer<typeof ApplicationEventPageSchema>;

/** An event of a run's feed: about one application, or about the run itself (`applicationId: null`). */
export const RunEventSchema = z.object({
  ...eventShape,
  runId: UuidSchema,
  applicationId: UuidSchema.nullable(),
});
export type RunEvent = z.infer<typeof RunEventSchema>;

export const RunEventPageSchema = eventPageOf(RunEventSchema);
export type RunEventPage = z.infer<typeof RunEventPageSchema>;

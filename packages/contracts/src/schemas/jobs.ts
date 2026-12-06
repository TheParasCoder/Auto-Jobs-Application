import { z } from 'zod';

import {
  MAX_BLOCKERS,
  MAX_COMPANY_NAME,
  MAX_DESCRIPTION_TEXT,
  MAX_EXPLANATION_TEXT,
  MAX_JOB_SOURCES,
  MAX_JOB_TITLE,
  MAX_LINE_TEXT,
  MAX_LOCATION_TEXT,
  MAX_MATCH_LIST,
  MAX_MONEY_AMOUNT,
  MAX_SHORT_TEXT,
} from '../limits';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  ExternalIdSchema,
  IsoDateTimeSchema,
  UrlStringSchema,
  UuidSchema,
} from './common';
import {
  ApplicationStatusSchema,
  EmploymentTypeSchema,
  JobSourceKindSchema,
  JobStatusSchema,
  MatchClassSchema,
  PayPeriodSchema,
  PortalIdSchema,
  ProviderIdSchema,
  RouteEvidenceSourceSchema,
  RouteLabelSchema,
  RouteTypeSchema,
  WorkModeSchema,
} from './enum-schemas';
import { RevisionSchema } from './forms';

// --- Route ---------------------------------------------------------------------------------

export const RouteEvidenceSchema = z.object({
  source: RouteEvidenceSourceSchema,
  /** Short, displayable reason (e.g. "apply link stays on the board host"). */
  detail: z.string().max(MAX_LINE_TEXT),
});
export type RouteEvidence = z.infer<typeof RouteEvidenceSchema>;

/** Only `integration_verified` routes may enter auto-submit; a `user_label` never does. */
export const RouteInfoSchema = z.object({
  type: RouteTypeSchema,
  evidence: RouteEvidenceSchema,
});
export type RouteInfo = z.infer<typeof RouteInfoSchema>;

// --- Posting (adapter output) --------------------------------------------------------------

const payNumber = z.number().min(0).max(MAX_MONEY_AMOUNT);

/** Pay as stated by a posting; any part may be missing. */
export const PostingCompensationSchema = z
  .object({
    min: payNumber.nullable(),
    max: payNumber.nullable(),
    currency: CurrencyCodeSchema.nullable(),
    period: PayPeriodSchema.nullable(),
  })
  .refine((c) => c.min === null || c.max === null || c.min <= c.max, {
    message: 'Compensation minimum must not exceed the maximum',
    path: ['min'],
  });
export type PostingCompensation = z.infer<typeof PostingCompensationSchema>;

/** A normalised posting as an adapter returns it from `discover`. */
export const PostingSchema = z.object({
  provider: ProviderIdSchema,
  tenant: ExternalIdSchema,
  sourceJobId: ExternalIdSchema,
  title: z.string().min(1).max(MAX_JOB_TITLE),
  company: z.string().min(1).max(MAX_COMPANY_NAME),
  locationText: z.string().max(MAX_LOCATION_TEXT).nullable(),
  workMode: WorkModeSchema.nullable(),
  employmentType: EmploymentTypeSchema.nullable(),
  /** Plain text (rich text is converted on the server). */
  descriptionText: z.string().max(MAX_DESCRIPTION_TEXT),
  originalUrl: UrlStringSchema,
  applyUrl: UrlStringSchema.nullable(),
  requisitionId: ExternalIdSchema.nullable(),
  publishedAt: IsoDateTimeSchema.nullable(),
  updatedAt: IsoDateTimeSchema.nullable(),
  compensation: PostingCompensationSchema.nullable(),
  route: RouteInfoSchema,
  /** sha256 of the normalised content. */
  revision: RevisionSchema,
});
export type Posting = z.infer<typeof PostingSchema>;

// --- API DTOs ------------------------------------------------------------------------------

/** A canonical job as cards and lists show it. `route` is the effective route (including the user's label). */
export const JobSummarySchema = z.object({
  id: UuidSchema,
  title: z.string().max(MAX_JOB_TITLE),
  company: z.string().max(MAX_COMPANY_NAME),
  locationText: z.string().max(MAX_LOCATION_TEXT).nullable(),
  city: z.string().max(MAX_SHORT_TEXT).nullable(),
  country: CountryCodeSchema.nullable(),
  workMode: WorkModeSchema.nullable(),
  employmentType: EmploymentTypeSchema.nullable(),
  compensation: PostingCompensationSchema.nullable(),
  route: RouteInfoSchema,
  status: JobStatusSchema,
  /** `manual` = the candidate's own import ("Manual entry" badge); never feed-verified. */
  sourceKind: JobSourceKindSchema,
  publishedAt: IsoDateTimeSchema.nullable(),
  lastSeenAt: IsoDateTimeSchema,
});
export type JobSummary = z.infer<typeof JobSummarySchema>;

/** One source alias behind a canonical job. */
export const JobSourceSchema = z.object({
  provider: ProviderIdSchema,
  tenant: ExternalIdSchema,
  sourceJobId: ExternalIdSchema,
  boardId: UuidSchema.nullable(),
  url: UrlStringSchema,
  lastSeenAt: IsoDateTimeSchema,
});
export type JobSource = z.infer<typeof JobSourceSchema>;

/** Auto-submit eligibility as computed by the effective policy (never by the score). */
export const AutoEligibilitySchema = z.object({
  eligible: z.boolean(),
  blockers: z.array(z.string().max(MAX_LINE_TEXT)).max(MAX_BLOCKERS),
});
export type AutoEligibility = z.infer<typeof AutoEligibilitySchema>;

export const ApplicationRefSchema = z.object({ id: UuidSchema, status: ApplicationStatusSchema });
export type ApplicationRef = z.infer<typeof ApplicationRefSchema>;

export const JobDetailSchema = JobSummarySchema.extend({
  descriptionText: z.string().max(MAX_DESCRIPTION_TEXT),
  originalUrl: UrlStringSchema,
  applyUrl: UrlStringSchema.nullable(),
  requisitionId: ExternalIdSchema.nullable(),
  /** The route derived from source metadata or the integration, before any user label. */
  sourceRoute: RouteInfoSchema,
  routeLabel: RouteLabelSchema.nullable(),
  sources: z.array(JobSourceSchema).max(MAX_JOB_SOURCES),
  firstSeenAt: IsoDateTimeSchema,
  missingSince: IsoDateTimeSchema.nullable(),
  expiredAt: IsoDateTimeSchema.nullable(),
  /** Set when the candidate merged this job into another one. */
  mergedIntoJobId: UuidSchema.nullable(),
  application: ApplicationRefSchema.nullable(),
  autoEligibility: AutoEligibilitySchema,
});
export type JobDetail = z.infer<typeof JobDetailSchema>;

export const JobImportManualBodySchema = z.strictObject({
  /** Must pass `assessUrl`. Stored, never fetched. */
  url: UrlStringSchema,
  title: z.string().min(1).max(MAX_JOB_TITLE),
  company: z.string().min(1).max(MAX_COMPANY_NAME),
  locationText: z.string().max(MAX_LOCATION_TEXT).optional(),
  descriptionText: z.string().max(MAX_DESCRIPTION_TEXT).optional(),
  portal: PortalIdSchema.optional(),
  routeLabel: RouteLabelSchema.optional(),
});
export type JobImportManualBody = z.infer<typeof JobImportManualBodySchema>;

export const JobSetRouteLabelBodySchema = z.strictObject({ label: RouteLabelSchema.nullable() });
export type JobSetRouteLabelBody = z.infer<typeof JobSetRouteLabelBodySchema>;

export const JobMergeBodySchema = z.strictObject({ intoJobId: UuidSchema });
export type JobMergeBody = z.infer<typeof JobMergeBodySchema>;

export const JobDismissDuplicateBodySchema = z.strictObject({ ofJobId: UuidSchema });
export type JobDismissDuplicateBody = z.infer<typeof JobDismissDuplicateBodySchema>;

// --- Matching ------------------------------------------------------------------------------

const matchText = z.string().max(MAX_EXPLANATION_TEXT);
const matchList = z.array(matchText).max(MAX_MATCH_LIST);

/** One ranking signal. An unknown signal has `score: null`, is neutral, and lowers coverage. */
export const SignalSchema = z.object({
  known: z.boolean(),
  score: z.number().min(0).max(1).nullable(),
  weight: z.number().min(0).max(100),
  explanation: matchText,
  matched: matchList,
  missing: matchList,
});
export type Signal = z.infer<typeof SignalSchema>;

export const MatchSignalsSchema = z.object({
  skills: SignalSchema,
  title: SignalSchema,
  location: SignalSchema,
  experience: SignalSchema,
  compensation: SignalSchema,
});
export type MatchSignals = z.infer<typeof MatchSignalsSchema>;

export const MatchResultSchema = z.object({
  relevant: z.boolean(),
  /** 0..100, one decimal. */
  score: z.number().min(0).max(100),
  /** 0..1: share of the weight backed by evidence. */
  coverage: z.number().min(0).max(1),
  signals: MatchSignalsSchema,
  classification: MatchClassSchema,
  reasons: matchList,
  missingRequirements: matchList,
  dealBreakers: matchList,
  autoEligible: z.boolean(),
  autoBlockers: matchList,
});
export type MatchResult = z.infer<typeof MatchResultSchema>;

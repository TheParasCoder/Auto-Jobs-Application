import { z } from 'zod';

import {
  MAX_BLOCKERS,
  MAX_COMPANY_NAME,
  MAX_CONSENT_TEXT,
  MAX_LINE_TEXT,
  MAX_PER_DAY_CAP,
  MAX_PER_RUN_CAP,
  MAX_PREVIEW_APPLICATIONS,
  MAX_RUN_APPLICATIONS,
  MAX_SHORT_TEXT,
} from '../limits';
import { CountSchema, ExternalIdSchema, IsoDateTimeSchema, UuidSchema } from './common';
import { SelectedCvSchema } from './applications';
import {
  ApplicationStatusSchema,
  ProviderIdSchema,
  RunItemStateSchema,
  RunStatusSchema,
} from './enum-schemas';
import { JobSummarySchema } from './jobs';
import { AutoRunRulesSchema } from './providers';

const perRunCap = z.number().int().min(1).max(MAX_PER_RUN_CAP);
const perDayCap = z.number().int().min(1).max(MAX_PER_DAY_CAP);

// --- Preview: exactly what the consent screen shows ----------------------------------------

export const AutoRunPreviewBodySchema = z.strictObject({
  /** Omit to preview every `draft_ready` application. */
  applicationIds: z.array(UuidSchema).max(MAX_PREVIEW_APPLICATIONS).optional(),
});
export type AutoRunPreviewBody = z.infer<typeof AutoRunPreviewBodySchema>;

export const AutoRunEligibleSchema = z.object({
  applicationId: UuidSchema,
  job: JobSummarySchema,
  provider: ProviderIdSchema,
  tenant: ExternalIdSchema,
  employer: z.string().max(MAX_COMPANY_NAME),
});
export type AutoRunEligible = z.infer<typeof AutoRunEligibleSchema>;

export const AutoRunNotEligibleSchema = z.object({
  applicationId: UuidSchema,
  job: JobSummarySchema,
  blockers: z.array(z.string().max(MAX_LINE_TEXT)).max(MAX_BLOCKERS),
});
export type AutoRunNotEligible = z.infer<typeof AutoRunNotEligibleSchema>;

export const AutoRunPreviewSchema = z.object({
  eligible: z.array(AutoRunEligibleSchema).max(MAX_PREVIEW_APPLICATIONS),
  notEligible: z.array(AutoRunNotEligibleSchema).max(MAX_PREVIEW_APPLICATIONS),
  /** Display names of the providers the run would send to. */
  providers: z.array(z.string().max(MAX_SHORT_TEXT)).max(MAX_PREVIEW_APPLICATIONS),
  employers: z.array(z.string().max(MAX_COMPANY_NAME)).max(MAX_PREVIEW_APPLICATIONS),
  cv: SelectedCvSchema.nullable(),
  rules: AutoRunRulesSchema,
  /** Plain-language statements of how answers are used (e.g. "Sensitive questions are never sent automatically"). */
  answerPolicy: z.array(z.string().max(MAX_LINE_TEXT)).max(20),
  caps: z.object({ perRun: perRunCap, perDay: perDayCap, remainingToday: CountSchema }),
  defaultExpiresAt: IsoDateTimeSchema,
  consent: z.object({ textVersion: z.string().max(MAX_SHORT_TEXT), text: z.string().max(MAX_CONSENT_TEXT) }),
});
export type AutoRunPreview = z.infer<typeof AutoRunPreviewSchema>;

// --- Start ---------------------------------------------------------------------------------

export const AutoRunStartBodySchema = z.strictObject({
  applicationIds: z.array(UuidSchema).min(1).max(MAX_RUN_APPLICATIONS),
  cvAssetId: UuidSchema,
  perRunCap,
  perDayCap,
  expiresAt: IsoDateTimeSchema,
  /** A run never starts implicitly: the acknowledgement must be literally `true`. */
  consent: z.strictObject({
    textVersion: z.string().min(1).max(MAX_SHORT_TEXT),
    acknowledged: z.literal(true),
  }),
});
export type AutoRunStartBody = z.infer<typeof AutoRunStartBodySchema>;

// --- Run -----------------------------------------------------------------------------------

export const AutoRunItemSchema = z.object({
  applicationId: UuidSchema,
  job: JobSummarySchema,
  state: RunItemStateSchema,
  applicationStatus: ApplicationStatusSchema,
  /** A request to the provider may be on the wire: it is left to finish, even after Stop. */
  inFlight: z.boolean(),
});
export type AutoRunItem = z.infer<typeof AutoRunItemSchema>;

export const AutoRunCountsSchema = z.object({
  total: CountSchema,
  pending: CountSchema,
  inFlight: CountSchema,
  done: CountSchema,
  review: CountSchema,
  cancelled: CountSchema,
  failed: CountSchema,
});
export type AutoRunCounts = z.infer<typeof AutoRunCountsSchema>;

export const AutoRunSchema = z.object({
  id: UuidSchema,
  status: RunStatusSchema,
  caps: z.object({ perRun: perRunCap, perDay: perDayCap }),
  sentCount: CountSchema,
  expiresAt: IsoDateTimeSchema,
  items: z.array(AutoRunItemSchema).max(MAX_RUN_APPLICATIONS),
  counts: AutoRunCountsSchema,
  createdAt: IsoDateTimeSchema,
  pausedAt: IsoDateTimeSchema.nullable(),
  stoppedAt: IsoDateTimeSchema.nullable(),
  completedAt: IsoDateTimeSchema.nullable(),
});
export type AutoRun = z.infer<typeof AutoRunSchema>;

export const AutoRunCurrentSchema = z.object({ run: AutoRunSchema.nullable() });
export type AutoRunCurrent = z.infer<typeof AutoRunCurrentSchema>;

/** `auto_runs.rules_snapshot` jsonb. */
export const RulesSnapshotSchema = AutoRunRulesSchema;
export type RulesSnapshot = z.infer<typeof RulesSnapshotSchema>;

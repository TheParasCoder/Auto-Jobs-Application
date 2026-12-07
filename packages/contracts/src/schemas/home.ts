// The guided journey: the Home summary (where the candidate stands, the one next action, counters,
// outcomes and follow-ups) and the Auto apply switch.
import { z } from 'zod';

import { MAX_FOLLOW_UPS } from '../limits';
import { CodeSchema, CountSchema, IsoDateTimeSchema, UuidSchema } from './common';
import {
  JourneyStepSchema,
  NextActionKindSchema,
  OutcomeStatusSchema,
  RunStatusSchema,
} from './enum-schemas';
import { JobSummarySchema } from './jobs';
import { AutoRunStartBodySchema } from './runs';
import { CountersSchema } from './search';

// --- Auto apply switch ---------------------------------------------------------------------

/**
 * The consent payload of the switch: exactly what `autoRunStart` asks for, without the list of
 * applications (the switch covers the drafts prepared while it is on).
 */
export const AutoApplyConsentSchema = AutoRunStartBodySchema.omit({ applicationIds: true });
export type AutoApplyConsent = z.infer<typeof AutoApplyConsentSchema>;

/**
 * `autoApplySwitch`. Turning on needs `consent` the first time (and again once the stored consent
 * has expired, was revoked or its text changed); turning off pauses the open run.
 */
export const AutoApplySwitchBodySchema = z.strictObject({
  enabled: z.boolean(),
  consent: AutoApplyConsentSchema.optional(),
});
export type AutoApplySwitchBody = z.infer<typeof AutoApplySwitchBodySchema>;

/** The stored consent behind the switch, as the panel shows it. */
export const AutoApplyConsentStateSchema = z.object({
  /** False once it expired, was revoked, its text changed or its CV is gone: the switch then sends nothing. */
  valid: z.boolean(),
  /** Why it is not valid: `consent_expired`, `consent_revoked`, `consent_text_changed`, `cv_not_ready`. */
  reason: CodeSchema.nullable(),
  expiresAt: IsoDateTimeSchema,
  cvAssetId: UuidSchema,
  perRunCap: z.number().int().min(1),
  perDayCap: z.number().int().min(1),
});
export type AutoApplyConsentState = z.infer<typeof AutoApplyConsentStateSchema>;

/** The candidate's open run, in short. */
export const AutoApplyRunSchema = z.object({
  id: UuidSchema,
  status: RunStatusSchema,
  sentCount: CountSchema,
  perRunCap: z.number().int().min(0),
  expiresAt: IsoDateTimeSchema,
  /** True when it was started under the switch (not by hand from the consent screen). */
  startedBySwitch: z.boolean(),
});
export type AutoApplyRun = z.infer<typeof AutoApplyRunSchema>;

/** `autoApplyGet` / `autoApplySwitch` response. */
export const AutoApplyStateSchema = z.object({
  enabled: z.boolean(),
  enabledAt: IsoDateTimeSchema.nullable(),
  consentReceiptId: UuidSchema.nullable(),
  consent: AutoApplyConsentStateSchema.nullable(),
  run: AutoApplyRunSchema.nullable(),
  /** False where nothing can be sent automatically (production today): everything goes to guided mode. */
  submissionsEnabled: z.boolean(),
});
export type AutoApplyState = z.infer<typeof AutoApplyStateSchema>;

/** The switch as stored (account export). */
export const AutoApplySettingSchema = z.object({
  enabled: z.boolean(),
  enabledAt: IsoDateTimeSchema.nullable(),
  consentReceiptId: UuidSchema.nullable(),
  updatedAt: IsoDateTimeSchema,
});
export type AutoApplySetting = z.infer<typeof AutoApplySettingSchema>;

// --- Home ----------------------------------------------------------------------------------

/**
 * The one big button. `count` says how many things it is about (e.g. 3 questions to answer);
 * `applicationId` / `searchRunId` name the thing to open when there is exactly one obvious target.
 */
export const NextActionSchema = z.object({
  kind: NextActionKindSchema,
  count: CountSchema,
  applicationId: UuidSchema.nullable(),
  searchRunId: UuidSchema.nullable(),
});
export type NextAction = z.infer<typeof NextActionSchema>;

/** How many applications have each outcome ("3 interviews"). */
export const OutcomeCountsSchema = z.object({
  heard_back: CountSchema,
  interview: CountSchema,
  offer: CountSchema,
  rejected: CountSchema,
  no_reply: CountSchema,
  withdrew: CountSchema,
});
export type OutcomeCounts = z.infer<typeof OutcomeCountsSchema>;

/** An application sent or applied long enough ago that it is worth asking what happened. */
export const FollowUpSchema = z.object({
  applicationId: UuidSchema,
  job: JobSummarySchema,
  status: OutcomeStatusSchema,
  /** `submittedAt` for a confirmed submission, else `manualReportedAt`. */
  sentAt: IsoDateTimeSchema,
  daysSince: CountSchema,
});
export type FollowUp = z.infer<typeof FollowUpSchema>;

/** `homeSummary` */
export const HomeSummarySchema = z.object({
  /** "You are here" (never `signin`: the route needs a session). */
  journeyStep: JourneyStepSchema,
  nextAction: NextActionSchema,
  counters: CountersSchema,
  outcomes: OutcomeCountsSchema,
  /** Oldest first. */
  followUps: z.object({ items: z.array(FollowUpSchema).max(MAX_FOLLOW_UPS), total: CountSchema }),
  autoApply: AutoApplyStateSchema,
});
export type HomeSummary = z.infer<typeof HomeSummarySchema>;

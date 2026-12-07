import { z } from 'zod';

import {
  MAX_CONSENT_TEXT,
  MAX_EXPLANATION_TEXT,
  MAX_LINE_TEXT,
  MAX_PER_DAY_CAP,
  MAX_PER_RUN_CAP,
  MAX_RECEIPT_SUMMARY_KEYS,
  MAX_RUN_APPLICATIONS,
  MAX_SHORT_TEXT,
  MAX_COMPANY_NAME,
  MAX_TARGET_LOCATIONS,
  MAX_TARGET_TITLES,
} from '../limits';
import { CodeSchema, ExternalIdSchema, IsoDateTimeSchema, UuidSchema } from './common';
import {
  AppEnvSchema,
  CapabilitySchema,
  ConsentKindSchema,
  ProviderIdSchema,
  RouteFilterSchema,
  SubmitAmbiguousReasonSchema,
  SubmitRejectCodeSchema,
} from './enum-schemas';
import { RankingWeightsSchema, TargetLocationSchema, TargetTitleSchema } from './preferences';

// --- Submit / reconcile results (10-domain section 9) --------------------------------------

/** Redacted facts a provider returned with its receipt. Never answer values or CV content. */
export const ProviderSummarySchema = z
  .record(z.string().max(64), z.union([z.string().max(MAX_LINE_TEXT), z.number(), z.boolean()]))
  .refine((summary) => Object.keys(summary).length <= MAX_RECEIPT_SUMMARY_KEYS, {
    message: 'Too many summary entries',
  });
export type ProviderSummary = z.infer<typeof ProviderSummarySchema>;

export const ProviderReceiptSchema = z.object({
  providerReceiptId: ExternalIdSchema,
  acceptedAt: IsoDateTimeSchema,
  summary: ProviderSummarySchema,
});
export type ProviderReceipt = z.infer<typeof ProviderReceiptSchema>;

const resultDetail = z.string().max(MAX_EXPLANATION_TEXT);

/** An HTTP 2xx is not acceptance: `accepted` needs the provider-defined acceptance signal. */
export const SubmitResultSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('accepted'), receipt: ProviderReceiptSchema }),
  z.object({
    outcome: z.literal('rejected'),
    code: SubmitRejectCodeSchema,
    retryable: z.boolean(),
    detail: resultDetail,
  }),
  /** Failed before any byte left the process: safe to retry. */
  z.object({ outcome: z.literal('not_sent'), detail: resultDetail }),
  z.object({ outcome: z.literal('ambiguous'), reason: SubmitAmbiguousReasonSchema, detail: resultDetail }),
]);
export type SubmitResult = z.infer<typeof SubmitResultSchema>;

export const ReconcileResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('accepted'), receipt: ProviderReceiptSchema }),
  z.object({ status: z.literal('not_found') }),
  z.object({ status: z.literal('unavailable'), detail: resultDetail }),
]);
export type ReconcileResult = z.infer<typeof ReconcileResultSchema>;

// --- Grants and kill switches --------------------------------------------------------------

/** `provider_grants.scope`: what the written permission covers. Null limits mean "config decides". */
export const GrantScopeSchema = z.strictObject({
  maxPerRun: z.number().int().min(1).max(MAX_PER_RUN_CAP).nullable(),
  maxPerDay: z.number().int().min(1).max(MAX_PER_DAY_CAP).nullable(),
  note: z.string().max(MAX_LINE_TEXT).nullable(),
});
export type GrantScope = z.infer<typeof GrantScopeSchema>;

export const EMPTY_GRANT_SCOPE: Readonly<GrantScope> = { maxPerRun: null, maxPerDay: null, note: null };

/** A tenant-specific permission for one capability, stored by an operator. */
export const ProviderGrantSchema = z.object({
  id: UuidSchema,
  provider: ProviderIdSchema,
  tenant: ExternalIdSchema,
  capability: CapabilitySchema,
  scope: GrantScopeSchema,
  environment: AppEnvSchema,
  isFixture: z.boolean(),
  grantedBy: z.string().max(MAX_SHORT_TEXT),
  evidenceRef: z.string().max(MAX_LINE_TEXT),
  grantedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema.nullable(),
  revokedAt: IsoDateTimeSchema.nullable(),
});
export type ProviderGrant = z.infer<typeof ProviderGrantSchema>;

/** `global` or `provider:<ProviderId>`. */
export const KillSwitchScopeSchema = z.union([
  z.literal('global'),
  z.templateLiteral(['provider:', ProviderIdSchema]),
]);
export type KillSwitchScope = z.infer<typeof KillSwitchScopeSchema>;

export const KillSwitchSchema = z.object({
  scope: KillSwitchScopeSchema,
  engaged: z.boolean(),
  reason: z.string().max(MAX_LINE_TEXT),
  updatedBy: z.string().max(MAX_SHORT_TEXT),
  updatedAt: IsoDateTimeSchema,
});
export type KillSwitch = z.infer<typeof KillSwitchSchema>;

// --- Consent -------------------------------------------------------------------------------

/** The search / ranking rules shown on the consent screen and snapshotted on the run. */
export const AutoRunRulesSchema = z.object({
  titles: z.array(TargetTitleSchema).max(MAX_TARGET_TITLES),
  locations: z.array(TargetLocationSchema).max(MAX_TARGET_LOCATIONS),
  routeFilter: RouteFilterSchema,
  weights: RankingWeightsSchema,
});
export type AutoRunRules = z.infer<typeof AutoRunRulesSchema>;

export const ConsentTargetSchema = z.object({
  provider: ProviderIdSchema,
  tenant: ExternalIdSchema,
  employer: z.string().max(MAX_COMPANY_NAME),
});
export type ConsentTarget = z.infer<typeof ConsentTargetSchema>;

/** `consent_receipts.scope`: exactly what was shown and agreed. The worker re-checks it before sending. */
export const ConsentScopeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('auto_run'),
    applicationIds: z.array(UuidSchema).min(1).max(MAX_RUN_APPLICATIONS),
    targets: z.array(ConsentTargetSchema).max(MAX_RUN_APPLICATIONS),
    cvAssetId: UuidSchema,
    perRunCap: z.number().int().min(1).max(MAX_PER_RUN_CAP),
    perDayCap: z.number().int().min(1).max(MAX_PER_DAY_CAP),
    expiresAt: IsoDateTimeSchema,
    rules: AutoRunRulesSchema,
    answerPolicy: z.array(z.string().max(MAX_LINE_TEXT)).max(20),
    text: z.string().max(MAX_CONSENT_TEXT),
    /** Set when the run was started (or extended) under the Auto apply switch: the standing receipt. */
    standingConsentId: UuidSchema.optional(),
  }),
  /**
   * The standing agreement behind the Auto apply switch: the same consent screen as a run, without a
   * list of applications. A run started under it gets its own `auto_run` receipt with the exact
   * applications, providers and employers, never more than this allows.
   */
  z.object({
    kind: z.literal('auto_apply'),
    cvAssetId: UuidSchema,
    perRunCap: z.number().int().min(1).max(MAX_PER_RUN_CAP),
    perDayCap: z.number().int().min(1).max(MAX_PER_DAY_CAP),
    expiresAt: IsoDateTimeSchema,
    rules: AutoRunRulesSchema,
    answerPolicy: z.array(z.string().max(MAX_LINE_TEXT)).max(20),
    text: z.string().max(MAX_CONSENT_TEXT),
  }),
  z.object({ kind: z.literal('profile_write'), provider: ProviderIdSchema, tenant: ExternalIdSchema }),
  z.object({ kind: z.literal('ai_processing'), purposes: z.array(CodeSchema).max(20) }),
]);
export type ConsentScope = z.infer<typeof ConsentScopeSchema>;
export type AutoRunConsentScope = Extract<ConsentScope, { kind: 'auto_run' }>;
export type AutoApplyConsentScope = Extract<ConsentScope, { kind: 'auto_apply' }>;

export const ConsentReceiptSchema = z.object({
  id: UuidSchema,
  kind: ConsentKindSchema,
  scope: ConsentScopeSchema,
  textVersion: z.string().max(MAX_SHORT_TEXT),
  grantedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema.nullable(),
  revokedAt: IsoDateTimeSchema.nullable(),
});
export type ConsentReceipt = z.infer<typeof ConsentReceiptSchema>;

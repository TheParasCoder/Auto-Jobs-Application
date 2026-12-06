import { z } from 'zod';

import { MAX_LINE_TEXT, MAX_SHORT_TEXT } from '../limits';
import { ExternalIdSchema } from './common';
import { AppEnvSchema, CapabilitySchema, ProviderIdSchema } from './enum-schemas';

/** One decision of the effective policy (`domain/policy.evaluateCapability`). */
export const CapabilityDecisionSchema = z.object({
  capability: CapabilitySchema,
  allowed: z.boolean(),
  /** A short code such as `ok`, `grant_missing`, `grant_expired`, `kill_switch_engaged`; null when there is nothing to add. */
  reason: z.string().max(MAX_LINE_TEXT).nullable(),
});
export type CapabilityDecision = z.infer<typeof CapabilityDecisionSchema>;

export const TenantPolicySchema = z.object({
  tenant: ExternalIdSchema,
  capabilities: z.array(CapabilityDecisionSchema).max(CapabilitySchema.options.length),
});
export type TenantPolicy = z.infer<typeof TenantPolicySchema>;

export const ProviderPolicySchema = z.object({
  id: ProviderIdSchema,
  /** Shown as is: the extension has no client-side provider name map. */
  displayName: z.string().max(MAX_SHORT_TEXT),
  tenants: z.array(TenantPolicySchema).max(500),
});
export type ProviderPolicy = z.infer<typeof ProviderPolicySchema>;

/** The effective policy the UI and the worker share. */
export const PolicySchema = z.object({
  env: AppEnvSchema,
  submissionsEnabled: z.boolean(),
  killSwitch: z.object({
    global: z.boolean(),
    /** Ids of the providers whose own kill switch is engaged. */
    providers: z.array(z.string().max(MAX_SHORT_TEXT)).max(ProviderIdSchema.options.length),
  }),
  providers: z.array(ProviderPolicySchema).max(ProviderIdSchema.options.length),
});
export type Policy = z.infer<typeof PolicySchema>;

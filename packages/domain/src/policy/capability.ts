import type { AppEnv, Capability, ProviderId } from '@jaa/contracts';

/** Why the effective policy refuses a capability. The first four names are contract error codes. */
export const CAPABILITY_DENY_REASONS = [
  'grant_missing',
  'grant_expired',
  'grant_revoked',
  'kill_switch_engaged',
  'capability_not_supported',
  'fixture_in_production',
  'submissions_disabled',
  'grant_environment_mismatch',
  'board_not_enabled',
  'allowed_use_not_confirmed',
] as const;
export type CapabilityDenyReason = (typeof CAPABILITY_DENY_REASONS)[number];

/** The part of a stored grant the policy reads. Dates may be ISO strings (API) or Dates (database). */
export interface PolicyGrant {
  provider: ProviderId;
  tenant: string;
  capability: Capability;
  environment: AppEnv;
  expiresAt: string | Date | null;
  revokedAt: string | Date | null;
  isFixture: boolean;
}

/** An operator-configured public board (greenhouse / lever / ashby `discover`). */
export interface PolicyBoard {
  enabled: boolean;
  /** The operator recorded that the board's terms allow this use. */
  allowedUseConfirmed: boolean;
  isFixture: boolean;
}

/** Every fact the decision depends on. Nothing is read from anywhere else. */
export interface CapabilityInput {
  capability: Capability;
  provider: ProviderId;
  tenant: string;
  env: AppEnv;
  now: Date;
  /** What the bundled adapter can do at all (`ProviderAdapter.capabilities`). */
  adapterCapabilities: readonly Capability[];
  /** Stored grants; the ones for another provider, tenant or capability are ignored. */
  grants: readonly PolicyGrant[];
  killSwitch: { global: boolean; providers: readonly string[] };
  /** Config switch for outbound writes (`submit`, `profileWrite`). */
  submissionsEnabled: boolean;
  /** Required for `discover` on a public listing board; ignored otherwise. */
  board?: PolicyBoard | null;
}

export type CapabilityEvaluation =
  | { capability: Capability; allowed: true; reason: null }
  | { capability: Capability; allowed: false; reason: CapabilityDenyReason };

/** Providers whose `discover` reads a documented public listing: no database grant, but an approved board. */
export const PUBLIC_BOARD_PROVIDERS: readonly ProviderId[] = ['greenhouse', 'lever', 'ashby'];
const FIXTURE_PROVIDERS: readonly ProviderId[] = ['sample_employer'];
const WRITE_CAPABILITIES: readonly Capability[] = ['submit', 'profileWrite'];

function toTime(value: string | Date): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/** An unreadable expiry counts as expired: a grant is never extended by bad data. */
function isExpired(grant: PolicyGrant, now: Date): boolean {
  if (grant.expiresAt === null) return false;
  const at = toTime(grant.expiresAt);
  return Number.isNaN(at) || at <= now.getTime();
}

/**
 * The effective policy (10-domain section 9): the one decision the API (to prepare, and to tell the
 * UI) and the worker (immediately before an outbound write) both use. Pure: every fact is an input.
 */
export function evaluateCapability(input: CapabilityInput): CapabilityEvaluation {
  const { capability, provider, tenant, env, now } = input;
  const deny = (reason: CapabilityDenyReason): CapabilityEvaluation => ({
    capability,
    allowed: false,
    reason,
  });
  const allow: CapabilityEvaluation = { capability, allowed: true, reason: null };

  if (!input.adapterCapabilities.includes(capability)) return deny('capability_not_supported');
  // Fixtures never act in production, whatever the database says.
  if (env === 'production' && FIXTURE_PROVIDERS.includes(provider)) return deny('fixture_in_production');
  if (input.killSwitch.global || input.killSwitch.providers.includes(provider))
    return deny('kill_switch_engaged');
  if (WRITE_CAPABILITIES.includes(capability) && !input.submissionsEnabled)
    return deny('submissions_disabled');

  if (capability === 'discover' && PUBLIC_BOARD_PROVIDERS.includes(provider)) {
    const board = input.board ?? null;
    if (board === null || !board.enabled) return deny('board_not_enabled');
    if (env === 'production' && board.isFixture) return deny('fixture_in_production');
    if (!board.allowedUseConfirmed) return deny('allowed_use_not_confirmed');
    return allow;
  }

  const grants = input.grants.filter(
    (g) => g.provider === provider && g.tenant === tenant && g.capability === capability,
  );
  if (grants.length === 0) return deny('grant_missing');
  const sameEnv = grants.filter((g) => g.environment === env);
  if (sameEnv.length === 0) return deny('grant_environment_mismatch');
  const live = sameEnv.filter((g) => g.revokedAt === null);
  if (live.length === 0) return deny('grant_revoked');
  const current = live.filter((g) => !isExpired(g, now));
  if (current.length === 0) return deny('grant_expired');
  if (env === 'production' && current.every((g) => g.isFixture)) return deny('fixture_in_production');
  return allow;
}

const DENY_TEXT: Readonly<Record<CapabilityDenyReason, string>> = {
  grant_missing: 'There is no permission on record for this employer and action.',
  grant_expired: 'The permission for this employer has expired.',
  grant_revoked: 'The permission for this employer was revoked.',
  kill_switch_engaged: 'Automatic actions are switched off by the operator.',
  capability_not_supported: 'This integration cannot perform that action.',
  fixture_in_production: 'Test integrations are disabled in production.',
  submissions_disabled: 'Automatic submissions are disabled.',
  grant_environment_mismatch: 'The permission on record is for a different environment.',
  board_not_enabled: 'This job board is not enabled by the operator.',
  allowed_use_not_confirmed: 'Allowed use of this job board has not been confirmed by the operator.',
};

export function describeCapabilityDenial(reason: CapabilityDenyReason): string {
  return DENY_TEXT[reason];
}

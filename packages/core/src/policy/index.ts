import { CAPABILITIES, KILL_SWITCH_GLOBAL_SCOPE, KILL_SWITCH_PROVIDER_PREFIX } from '@jaa/contracts';
import type { AppEnv, Capability, GrantScope, Policy, ProviderId } from '@jaa/contracts';
import { killSwitches, providerGrants, sourceBoards } from '@jaa/db';
import type { Db } from '@jaa/db';
import { evaluateCapability, PUBLIC_BOARD_PROVIDERS } from '@jaa/domain';
import type { CapabilityDenyReason, CapabilityEvaluation, PolicyBoard, PolicyGrant } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import type { AppConfig, Clock } from '@jaa/platform';
import { and, eq } from 'drizzle-orm';

import type { AppContext } from '../context';

/** A stored grant as the policy reads it, with the limits the operator wrote down. */
export interface PolicyGrantFact extends PolicyGrant {
  id: string;
  scope: GrantScope;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

/** Everything the effective policy depends on besides the request itself, read at one moment. */
export interface PolicyFacts {
  env: AppEnv;
  now: Date;
  /** `SUBMISSIONS_ENABLED` from config. */
  submissionsEnabled: boolean;
  /** Staging: outbound writes may only go to fixture integrations. */
  submissionsFixtureOnly: boolean;
  /** `WRITES_KILL_SWITCH` from config: stops outbound writes without a database change. */
  writesKillSwitch: boolean;
  /** Engaged database switches. */
  killSwitch: { global: boolean; providers: string[] };
  grants: PolicyGrantFact[];
}

export interface PolicyFactsFilter {
  provider?: ProviderId;
  tenant?: string;
}

const WRITE_CAPABILITIES: readonly Capability[] = ['submit', 'profileWrite'];

/**
 * Reads grants, kill switches and the config switches. `db` may be a transaction handle, so the worker
 * can decide and act on one consistent view. The filter only narrows which grants are loaded.
 */
export async function loadPolicyFacts(
  db: Db,
  ctx: { config: AppConfig; clock: Clock },
  filter: PolicyFactsFilter = {},
): Promise<PolicyFacts> {
  const switches = await db
    .select({ scope: killSwitches.scope })
    .from(killSwitches)
    .where(eq(killSwitches.engaged, true));
  const grants = await db
    .select({
      id: providerGrants.id,
      provider: providerGrants.provider,
      tenant: providerGrants.tenant,
      capability: providerGrants.capability,
      environment: providerGrants.environment,
      expiresAt: providerGrants.expiresAt,
      revokedAt: providerGrants.revokedAt,
      isFixture: providerGrants.isFixture,
      scope: providerGrants.scope,
    })
    .from(providerGrants)
    .where(
      and(
        filter.provider === undefined ? undefined : eq(providerGrants.provider, filter.provider),
        filter.tenant === undefined ? undefined : eq(providerGrants.tenant, filter.tenant),
      ),
    );
  return {
    env: ctx.config.env,
    now: ctx.clock.now(),
    submissionsEnabled: ctx.config.features.submissionsEnabled,
    submissionsFixtureOnly: ctx.config.features.submissionsFixtureOnly,
    writesKillSwitch: ctx.config.features.writesKillSwitch,
    killSwitch: {
      global: switches.some((row) => row.scope === KILL_SWITCH_GLOBAL_SCOPE),
      providers: switches
        .filter((row) => row.scope.startsWith(KILL_SWITCH_PROVIDER_PREFIX))
        .map((row) => row.scope.slice(KILL_SWITCH_PROVIDER_PREFIX.length)),
    },
    grants,
  };
}

export interface PolicyQuestion {
  provider: ProviderId;
  tenant: string;
  capability: Capability;
  /**
   * The configured board, for `discover` on a public listing provider. Leave it out and
   * `checkCapability` looks the board up by provider and tenant.
   */
  board?: PolicyBoard | null;
}

/**
 * The effective policy for one question, from facts already loaded (use it to decide many questions
 * with one read). Pure apart from reading the bundled adapter's capability list.
 */
export function evaluatePolicy(
  ctx: Pick<AppContext, 'providers'>,
  facts: PolicyFacts,
  question: PolicyQuestion,
): CapabilityEvaluation {
  const { provider, tenant, capability } = question;
  const isWrite = WRITE_CAPABILITIES.includes(capability);
  const base = {
    capability,
    provider,
    tenant,
    env: facts.env,
    now: facts.now,
    adapterCapabilities: ctx.providers.get(provider)?.capabilities ?? [],
    killSwitch: {
      global: facts.killSwitch.global || (isWrite && facts.writesKillSwitch),
      providers: facts.killSwitch.providers,
    },
    submissionsEnabled: facts.submissionsEnabled,
    board: question.board ?? null,
  };
  const decision = evaluateCapability({ ...base, grants: facts.grants });
  if (!decision.allowed || !isWrite || !facts.submissionsFixtureOnly) return decision;
  // Staging: a write is only allowed on the strength of a fixture grant, whatever else is on record.
  const fixtureOnly = evaluateCapability({
    ...base,
    grants: facts.grants.filter((grant) => grant.isFixture),
  });
  return fixtureOnly.allowed ? fixtureOnly : { capability, allowed: false, reason: 'submissions_disabled' };
}

async function loadBoard(db: Db, provider: ProviderId, tenant: string): Promise<PolicyBoard | null> {
  const [row] = await db
    .select({
      enabled: sourceBoards.enabled,
      allowedUseConfirmedAt: sourceBoards.allowedUseConfirmedAt,
      isFixture: sourceBoards.isFixture,
    })
    .from(sourceBoards)
    .where(and(eq(sourceBoards.provider, provider), eq(sourceBoards.tenant, tenant)))
    .limit(1);
  if (row === undefined) return null;
  return {
    enabled: row.enabled,
    allowedUseConfirmed: row.allowedUseConfirmedAt !== null,
    isFixture: row.isFixture,
  };
}

/**
 * May this provider do this for this tenant, right now? The one decision the API (before preparing)
 * and the worker (immediately before an outbound call) both use. Reads the database through `db`.
 */
export async function checkCapability(
  ctx: AppContext,
  db: Db,
  question: PolicyQuestion,
): Promise<CapabilityEvaluation> {
  const { provider, tenant, capability } = question;
  const facts = await loadPolicyFacts(db, ctx, { provider, tenant });
  let board = question.board;
  if (board === undefined && capability === 'discover' && PUBLIC_BOARD_PROVIDERS.includes(provider)) {
    board = await loadBoard(db, provider, tenant);
  }
  return evaluatePolicy(ctx, facts, { provider, tenant, capability, board: board ?? null });
}

const DENIAL_ERROR_CODES = {
  grant_missing: 'grant_missing',
  grant_expired: 'grant_expired',
  grant_revoked: 'grant_revoked',
  kill_switch_engaged: 'kill_switch_engaged',
  capability_not_supported: 'feature_disabled',
  fixture_in_production: 'feature_disabled',
  submissions_disabled: 'feature_disabled',
  grant_environment_mismatch: 'grant_missing',
  board_not_enabled: 'feature_disabled',
  allowed_use_not_confirmed: 'feature_disabled',
} as const satisfies Record<CapabilityDenyReason, string>;

/** The AppError a refused capability becomes at the API boundary. `details.reason` keeps the exact reason. */
export function capabilityDenied(decision: {
  capability: Capability;
  reason: CapabilityDenyReason;
}): AppError {
  return new AppError(DENIAL_ERROR_CODES[decision.reason], undefined, {
    details: { capability: decision.capability, reason: decision.reason },
  });
}

/** `checkCapability` that throws `capabilityDenied` when the answer is no. */
export async function assertCapability(ctx: AppContext, db: Db, question: PolicyQuestion): Promise<void> {
  const decision = await checkCapability(ctx, db, question);
  if (!decision.allowed) throw capabilityDenied(decision);
}

const MAX_TENANTS_PER_PROVIDER = 500;

/**
 * The effective policy as the panel shows it (`policyGet`): every bundled provider, every tenant that
 * has a board or a grant, and the decision for each capability. The policy is the same for every
 * signed-in user; `userId` is only here because every service is called on behalf of one.
 */
export async function getPolicy(ctx: AppContext, _userId: string): Promise<Policy> {
  const facts = await loadPolicyFacts(ctx.db, ctx);
  const boards = await ctx.db
    .select({
      provider: sourceBoards.provider,
      tenant: sourceBoards.tenant,
      enabled: sourceBoards.enabled,
      allowedUseConfirmedAt: sourceBoards.allowedUseConfirmedAt,
      isFixture: sourceBoards.isFixture,
    })
    .from(sourceBoards);

  const providers = ctx.providers.list().map((adapter) => {
    const boardByTenant = new Map<string, PolicyBoard>();
    for (const board of boards) {
      if (board.provider !== adapter.id) continue;
      boardByTenant.set(board.tenant, {
        enabled: board.enabled,
        allowedUseConfirmed: board.allowedUseConfirmedAt !== null,
        isFixture: board.isFixture,
      });
    }
    const tenants = new Set<string>(boardByTenant.keys());
    for (const grant of facts.grants) if (grant.provider === adapter.id) tenants.add(grant.tenant);
    return {
      id: adapter.id,
      displayName: adapter.displayName,
      tenants: [...tenants]
        .sort()
        .slice(0, MAX_TENANTS_PER_PROVIDER)
        .map((tenant) => ({
          tenant,
          capabilities: CAPABILITIES.map((capability) => {
            const decision = evaluatePolicy(ctx, facts, {
              provider: adapter.id,
              tenant,
              capability,
              board: boardByTenant.get(tenant) ?? null,
            });
            return { capability, allowed: decision.allowed, reason: decision.reason };
          }),
        })),
    };
  });

  return {
    env: facts.env,
    submissionsEnabled: facts.submissionsEnabled,
    killSwitch: {
      global: facts.killSwitch.global || facts.writesKillSwitch,
      providers: [...facts.killSwitch.providers].sort(),
    },
    providers,
  };
}

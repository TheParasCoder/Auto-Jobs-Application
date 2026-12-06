// Provider grants: an operator's record that one tenant permits one capability in this environment.
// No live grant = the effective policy denies the capability.
import {
  CAPABILITIES,
  EMPTY_GRANT_SCOPE,
  GrantScopeSchema,
  MAX_ID_LENGTH,
  PROVIDER_IDS,
} from '@jaa/contracts';
import type { Capability, GrantScope, ProviderGrant, ProviderId } from '@jaa/contracts';
import { isUniqueViolation, providerGrants } from '@jaa/db';
import { AppError } from '@jaa/platform';
import { and, asc, eq, isNull } from 'drizzle-orm';

import { writeAudit } from '../audit';
import type { AppContext } from '../context';

export const OPS_GRANT_AUDIT_TYPES = { added: 'ops.grant_added', revoked: 'ops.grant_revoked' } as const;

/** The provider that only exists as a test integration: its grants are fixture grants by definition. */
const FIXTURE_PROVIDER: ProviderId = 'sample_employer';

type GrantRow = typeof providerGrants.$inferSelect;

function toProviderGrant(row: GrantRow): ProviderGrant {
  return {
    id: row.id,
    provider: row.provider,
    tenant: row.tenant,
    capability: row.capability,
    scope: row.scope,
    environment: row.environment,
    isFixture: row.isFixture,
    grantedBy: row.grantedBy,
    evidenceRef: row.evidenceRef,
    grantedAt: row.grantedAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

function invalid(path: string, message: string): AppError {
  return new AppError('validation_failed', message, { details: { issues: [{ path, message }] } });
}

function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

function isCapability(value: string): value is Capability {
  return (CAPABILITIES as readonly string[]).includes(value);
}

interface GrantTarget {
  provider: ProviderId;
  tenant: string;
  capability: Capability;
}

function parseTarget(input: { provider: string; tenant: string; capability: string }): GrantTarget {
  if (!isProviderId(input.provider)) {
    throw invalid('provider', `Unknown provider. Use one of: ${PROVIDER_IDS.join(', ')}.`);
  }
  if (!isCapability(input.capability)) {
    throw invalid('capability', `Unknown capability. Use one of: ${CAPABILITIES.join(', ')}.`);
  }
  const tenant = input.tenant.trim();
  if (tenant === '' || tenant.length > MAX_ID_LENGTH)
    throw invalid('tenant', 'Name the tenant the grant is for.');
  return { provider: input.provider, tenant, capability: input.capability };
}

export interface AddGrantInput {
  provider: string;
  tenant: string;
  capability: string;
  /** Who recorded it (an operator name or role; never a candidate). */
  grantedBy: string;
  /** Where the written permission is kept (ticket, contract reference). */
  evidenceRef: string;
  expiresAt?: Date | null;
  scope?: Partial<GrantScope>;
  /** A grant for a test integration. Always true for the sample employer; refused in production. */
  isFixture?: boolean;
}

/**
 * Records a grant for the environment this process runs in (`config.env`): a grant never reaches
 * across environments. Refuses fixture grants and the sample employer in production, a second live
 * grant for the same target (`conflict`: revoke the old one first), and the `manual` provider.
 */
export async function addGrant(ctx: AppContext, input: AddGrantInput): Promise<ProviderGrant> {
  const target = parseTarget(input);
  if (target.provider === 'manual') {
    throw invalid('provider', 'Manual imports have no integration, so there is nothing to grant.');
  }
  const isFixture = target.provider === FIXTURE_PROVIDER || input.isFixture === true;
  if (target.provider === FIXTURE_PROVIDER && input.isFixture === false) {
    throw invalid('isFixture', 'The sample employer is a test integration: its grants are fixture grants.');
  }
  if (isFixture && ctx.config.env === 'production') {
    throw new AppError('feature_disabled', 'Fixture grants cannot be recorded in production.');
  }
  const grantedBy = input.grantedBy.trim();
  const evidenceRef = input.evidenceRef.trim();
  if (grantedBy === '' || grantedBy.length > 120)
    throw invalid('grantedBy', 'Say who is recording this grant.');
  if (evidenceRef === '' || evidenceRef.length > 300) {
    throw invalid('evidenceRef', 'Say where the written permission for this grant is kept.');
  }
  const scope = GrantScopeSchema.safeParse({ ...EMPTY_GRANT_SCOPE, ...input.scope });
  if (!scope.success) throw invalid('scope', 'The grant limits are not valid.');
  const now = ctx.clock.now();
  const expiresAt = input.expiresAt ?? null;
  if (expiresAt !== null && !(expiresAt.getTime() > now.getTime())) {
    throw invalid('expiresAt', 'The expiry must be a date in the future.');
  }

  try {
    return await ctx.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(providerGrants)
        .values({
          ...target,
          scope: scope.data,
          environment: ctx.config.env,
          isFixture,
          grantedBy,
          evidenceRef,
          grantedAt: now,
          expiresAt,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (row === undefined) throw new AppError('internal_error');
      await writeAudit(tx, {
        userId: null,
        type: OPS_GRANT_AUDIT_TYPES.added,
        meta: { grantId: row.id, provider: row.provider, capability: row.capability, fixture: row.isFixture },
        at: now,
      });
      return toProviderGrant(row);
    });
  } catch (error) {
    if (isUniqueViolation(error, 'provider_grants_live_uq')) {
      throw new AppError('conflict', 'A live grant for this provider, tenant and capability already exists.');
    }
    throw error;
  }
}

export interface RevokeGrantInput {
  provider: string;
  tenant: string;
  capability: string;
  revokedBy?: string;
}

/** Revokes the live grant of this environment for the target. `not_found` when there is none. */
export async function revokeGrant(ctx: AppContext, input: RevokeGrantInput): Promise<ProviderGrant> {
  const target = parseTarget(input);
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(providerGrants)
      .set({ revokedAt: now, updatedAt: now })
      .where(
        and(
          eq(providerGrants.provider, target.provider),
          eq(providerGrants.tenant, target.tenant),
          eq(providerGrants.capability, target.capability),
          eq(providerGrants.environment, ctx.config.env),
          isNull(providerGrants.revokedAt),
        ),
      )
      .returning();
    if (row === undefined) throw new AppError('not_found', 'There is no live grant for this target.');
    await writeAudit(tx, {
      userId: null,
      type: OPS_GRANT_AUDIT_TYPES.revoked,
      meta: {
        grantId: row.id,
        provider: row.provider,
        capability: row.capability,
        by: (input.revokedBy ?? 'operator').slice(0, 120),
      },
      at: now,
    });
    return toProviderGrant(row);
  });
}

export interface ListGrantsFilter {
  provider?: string;
  tenant?: string;
  /** Default false: live grants only (an expired grant is still listed until it is revoked). */
  includeRevoked?: boolean;
  /** Default false: only grants of this process's environment. */
  allEnvironments?: boolean;
}

export async function listGrants(ctx: AppContext, filter: ListGrantsFilter = {}): Promise<ProviderGrant[]> {
  if (filter.provider !== undefined && !isProviderId(filter.provider)) {
    throw invalid('provider', `Unknown provider. Use one of: ${PROVIDER_IDS.join(', ')}.`);
  }
  const rows = await ctx.db
    .select()
    .from(providerGrants)
    .where(
      and(
        filter.provider === undefined ? undefined : eq(providerGrants.provider, filter.provider),
        filter.tenant === undefined ? undefined : eq(providerGrants.tenant, filter.tenant),
        filter.includeRevoked === true ? undefined : isNull(providerGrants.revokedAt),
        filter.allEnvironments === true ? undefined : eq(providerGrants.environment, ctx.config.env),
      ),
    )
    .orderBy(
      asc(providerGrants.provider),
      asc(providerGrants.tenant),
      asc(providerGrants.capability),
      asc(providerGrants.grantedAt),
    );
  return rows.map(toProviderGrant);
}

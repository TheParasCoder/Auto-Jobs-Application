import { EMPTY_GRANT_SCOPE, PolicySchema } from '@jaa/contracts';
import type { AppEnv, Capability, ProviderId } from '@jaa/contracts';
import { killSwitches, providerGrants, sourceBoards } from '@jaa/db';
import type { AppConfig } from '@jaa/platform';
import type { ProviderAdapter } from '@jaa/providers';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { providerRegistryOf } from '../context';
import type { AppContext } from '../context';
import { createTestContext, seedDemo } from '../testing';
import type { TestContext } from '../testing';
import { assertCapability, checkCapability, getPolicy, loadPolicyFacts } from './index';

function fakeAdapter(id: ProviderId, displayName: string, capabilities: Capability[]): ProviderAdapter {
  return { id, displayName, capabilities, hosts: () => [] };
}

// The policy only reads `capabilities`: stand-ins keep these tests independent of the real adapters.
const registry = providerRegistryOf([
  fakeAdapter('greenhouse', 'Greenhouse', ['discover']),
  // Not a real capability set: lets the staging rule be tested with a non-fixture provider.
  fakeAdapter('lever', 'Lever', ['discover', 'readQuestions', 'submit']),
  fakeAdapter('sample_employer', 'Sample employer', ['discover', 'readQuestions', 'submit', 'reconcile']),
  fakeAdapter('manual', 'Manual', []),
]);

const SAMPLE = { provider: 'sample_employer', tenant: 'acme-demo' } as const;

let t: TestContext;
let userId: string;

beforeAll(async () => {
  t = await createTestContext({ overrides: { providers: registry } });
  userId = t.seeded.users['demo-candidate-1'] ?? '';
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  // Back to the seeded state: fixture grants for the sample employer, switches off.
  await t.ctx.db.delete(providerGrants);
  await t.ctx.db.delete(killSwitches);
  await t.ctx.db.delete(sourceBoards);
  await seedDemo(t.ctx);
});

function withConfig(patch: { env?: AppEnv; features?: Partial<AppConfig['features']> }): AppContext {
  return {
    ...t.ctx,
    config: {
      ...t.ctx.config,
      ...(patch.env === undefined ? {} : { env: patch.env }),
      features: { ...t.ctx.config.features, ...patch.features },
    },
  };
}

function submitGrant() {
  return and(
    eq(providerGrants.provider, SAMPLE.provider),
    eq(providerGrants.tenant, SAMPLE.tenant),
    eq(providerGrants.capability, 'submit'),
  );
}

async function addGrant(input: {
  provider: ProviderId;
  tenant: string;
  capability: Capability;
  environment?: AppEnv;
  isFixture?: boolean;
}): Promise<void> {
  const now = t.clock.now();
  await t.ctx.db.insert(providerGrants).values({
    provider: input.provider,
    tenant: input.tenant,
    capability: input.capability,
    scope: { ...EMPTY_GRANT_SCOPE },
    environment: input.environment ?? 'test',
    isFixture: input.isFixture ?? false,
    grantedBy: 'test',
    evidenceRef: 'test',
    grantedAt: now,
    createdAt: now,
    updatedAt: now,
  });
}

async function engage(scope: string): Promise<void> {
  const now = t.clock.now();
  await t.ctx.db
    .insert(killSwitches)
    .values({ scope, engaged: true, reason: 'test', updatedBy: 'test', createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: killSwitches.scope, set: { engaged: true, updatedAt: now } });
}

describe('checkCapability', () => {
  it('allows what the seeded fixture grants cover', async () => {
    for (const capability of ['discover', 'readQuestions', 'submit', 'reconcile'] as const) {
      expect(await checkCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability })).toEqual({
        capability,
        allowed: true,
        reason: null,
      });
    }
  });

  it('refuses a tenant without a grant: grants are tenant-specific', async () => {
    const decision = await checkCapability(t.ctx, t.ctx.db, {
      provider: 'sample_employer',
      tenant: 'other-tenant',
      capability: 'submit',
    });
    expect(decision).toEqual({ capability: 'submit', allowed: false, reason: 'grant_missing' });
    await expect(
      assertCapability(t.ctx, t.ctx.db, {
        provider: 'sample_employer',
        tenant: 'other-tenant',
        capability: 'submit',
      }),
    ).rejects.toMatchObject({
      code: 'grant_missing',
      details: { capability: 'submit', reason: 'grant_missing' },
    });
  });

  it('refuses a capability the grant does not name', async () => {
    await t.ctx.db.delete(providerGrants).where(submitGrant());
    expect(await checkCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability: 'submit' })).toMatchObject({
      allowed: false,
      reason: 'grant_missing',
    });
    expect(await checkCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability: 'readQuestions' })).toMatchObject({
      allowed: true,
    });
  });

  it('refuses an expired grant, by the injected clock', async () => {
    const expiresAt = new Date(t.clock.now().getTime() + 60_000);
    await t.ctx.db.update(providerGrants).set({ expiresAt }).where(submitGrant());
    expect(await checkCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability: 'submit' })).toMatchObject({
      allowed: true,
    });
    t.clock.advance(60_000);
    expect(await checkCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability: 'submit' })).toEqual({
      capability: 'submit',
      allowed: false,
      reason: 'grant_expired',
    });
    await expect(
      assertCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability: 'submit' }),
    ).rejects.toMatchObject({
      code: 'grant_expired',
    });
  });

  it('refuses a revoked grant', async () => {
    await t.ctx.db.update(providerGrants).set({ revokedAt: t.clock.now() }).where(submitGrant());
    expect(await checkCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability: 'submit' })).toMatchObject({
      allowed: false,
      reason: 'grant_revoked',
    });
    await expect(
      assertCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability: 'submit' }),
    ).rejects.toMatchObject({
      code: 'grant_revoked',
    });
  });

  it('refuses a grant written for another environment', async () => {
    await t.ctx.db.update(providerGrants).set({ environment: 'staging' }).where(submitGrant());
    expect(await checkCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability: 'submit' })).toMatchObject({
      allowed: false,
      reason: 'grant_environment_mismatch',
    });
  });

  it('refuses everything while the global kill switch is engaged', async () => {
    await engage('global');
    for (const capability of ['discover', 'readQuestions', 'submit', 'reconcile'] as const) {
      expect(await checkCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability })).toMatchObject({
        allowed: false,
        reason: 'kill_switch_engaged',
      });
    }
    expect(
      await checkCapability(t.ctx, t.ctx.db, {
        provider: 'greenhouse',
        tenant: 'acmenetworks',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: false, reason: 'kill_switch_engaged' });
    await expect(
      assertCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability: 'submit' }),
    ).rejects.toMatchObject({
      code: 'kill_switch_engaged',
      httpStatus: 503,
    });
  });

  it('refuses only the provider whose own kill switch is engaged', async () => {
    await engage('provider:sample_employer');
    expect(await checkCapability(t.ctx, t.ctx.db, { ...SAMPLE, capability: 'submit' })).toMatchObject({
      allowed: false,
      reason: 'kill_switch_engaged',
    });
    expect(
      await checkCapability(t.ctx, t.ctx.db, {
        provider: 'greenhouse',
        tenant: 'acmenetworks',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: true });
  });

  it('ignores a kill switch row that is not engaged', async () => {
    const facts = await loadPolicyFacts(t.ctx.db, t.ctx);
    expect(facts.killSwitch).toEqual({ global: false, providers: [] });
  });

  it('stops outbound writes, and only those, when the config kill switch or SUBMISSIONS_ENABLED says so', async () => {
    const killed = withConfig({ features: { writesKillSwitch: true } });
    expect(await checkCapability(killed, killed.db, { ...SAMPLE, capability: 'submit' })).toMatchObject({
      allowed: false,
      reason: 'kill_switch_engaged',
    });
    expect(
      await checkCapability(killed, killed.db, { ...SAMPLE, capability: 'readQuestions' }),
    ).toMatchObject({
      allowed: true,
    });

    const disabled = withConfig({ features: { submissionsEnabled: false } });
    expect(await checkCapability(disabled, disabled.db, { ...SAMPLE, capability: 'submit' })).toMatchObject({
      allowed: false,
      reason: 'submissions_disabled',
    });
    expect(
      await checkCapability(disabled, disabled.db, { ...SAMPLE, capability: 'reconcile' }),
    ).toMatchObject({
      allowed: true,
    });
    await expect(
      assertCapability(disabled, disabled.db, { ...SAMPLE, capability: 'submit' }),
    ).rejects.toMatchObject({
      code: 'feature_disabled',
    });
  });

  it('never lets a fixture act in production, whatever the database says', async () => {
    const production = withConfig({ env: 'production' });
    // Even a grant written for production does not help the fixture provider.
    await t.ctx.db.update(providerGrants).set({ environment: 'production' }).where(submitGrant());
    expect(await checkCapability(production, production.db, { ...SAMPLE, capability: 'submit' })).toEqual({
      capability: 'submit',
      allowed: false,
      reason: 'fixture_in_production',
    });
    // A fixture grant for a real provider is refused too.
    await addGrant({
      provider: 'lever',
      tenant: 'realco',
      capability: 'submit',
      environment: 'production',
      isFixture: true,
    });
    expect(
      await checkCapability(production, production.db, {
        provider: 'lever',
        tenant: 'realco',
        capability: 'submit',
      }),
    ).toMatchObject({ allowed: false, reason: 'fixture_in_production' });
    // And so is discovery on a seeded fixture board.
    expect(
      await checkCapability(production, production.db, {
        provider: 'greenhouse',
        tenant: 'acmenetworks',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: false, reason: 'fixture_in_production' });
  });

  it('limits staging writes to fixture grants', async () => {
    const staging = withConfig({ env: 'staging', features: { submissionsFixtureOnly: true } });
    await addGrant({ provider: 'lever', tenant: 'realco', capability: 'submit', environment: 'staging' });
    await addGrant({
      provider: 'lever',
      tenant: 'realco',
      capability: 'readQuestions',
      environment: 'staging',
    });
    expect(
      await checkCapability(staging, staging.db, {
        provider: 'lever',
        tenant: 'realco',
        capability: 'submit',
      }),
    ).toEqual({ capability: 'submit', allowed: false, reason: 'submissions_disabled' });
    expect(
      await checkCapability(staging, staging.db, {
        provider: 'lever',
        tenant: 'realco',
        capability: 'readQuestions',
      }),
    ).toMatchObject({ allowed: true });

    await t.ctx.db.update(providerGrants).set({ environment: 'staging' }).where(submitGrant());
    expect(await checkCapability(staging, staging.db, { ...SAMPLE, capability: 'submit' })).toMatchObject({
      allowed: true,
    });
  });

  it('refuses what the bundled adapter cannot do, grant or not', async () => {
    await addGrant({ provider: 'greenhouse', tenant: 'acmenetworks', capability: 'submit' });
    expect(
      await checkCapability(t.ctx, t.ctx.db, {
        provider: 'greenhouse',
        tenant: 'acmenetworks',
        capability: 'submit',
      }),
    ).toMatchObject({ allowed: false, reason: 'capability_not_supported' });
    expect(
      await checkCapability(t.ctx, t.ctx.db, {
        provider: 'manual',
        tenant: 'anything',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: false, reason: 'capability_not_supported' });
  });

  it('lets a public board be discovered only when the operator enabled it and confirmed allowed use', async () => {
    const board = { provider: 'greenhouse', tenant: 'acmenetworks', capability: 'discover' } as const;
    const where = and(eq(sourceBoards.provider, 'greenhouse'), eq(sourceBoards.tenant, 'acmenetworks'));
    expect(await checkCapability(t.ctx, t.ctx.db, board)).toMatchObject({ allowed: true });

    await t.ctx.db.update(sourceBoards).set({ allowedUseConfirmedAt: null }).where(where);
    expect(await checkCapability(t.ctx, t.ctx.db, board)).toMatchObject({
      allowed: false,
      reason: 'allowed_use_not_confirmed',
    });
    await t.ctx.db
      .update(sourceBoards)
      .set({ enabled: false, allowedUseConfirmedAt: t.clock.now() })
      .where(where);
    expect(await checkCapability(t.ctx, t.ctx.db, board)).toMatchObject({
      allowed: false,
      reason: 'board_not_enabled',
    });
    expect(
      await checkCapability(t.ctx, t.ctx.db, {
        provider: 'greenhouse',
        tenant: 'not-configured',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: false, reason: 'board_not_enabled' });
    // A board the caller already holds is used as given.
    expect(
      await checkCapability(t.ctx, t.ctx.db, {
        ...board,
        board: { enabled: true, allowedUseConfirmed: true, isFixture: true },
      }),
    ).toMatchObject({ allowed: true });
  });

  it('can decide inside a transaction, on the transaction handle', async () => {
    const decision = await t.ctx.db.transaction(async (tx) => {
      await tx.update(providerGrants).set({ revokedAt: t.clock.now() }).where(submitGrant());
      return checkCapability(t.ctx, tx, { ...SAMPLE, capability: 'submit' });
    });
    expect(decision).toMatchObject({ allowed: false, reason: 'grant_revoked' });
  });
});

describe('getPolicy', () => {
  it('reports every bundled provider, its tenants and the decision per capability', async () => {
    const policy = PolicySchema.parse(await getPolicy(t.ctx, userId));
    expect(policy.env).toBe('test');
    expect(policy.submissionsEnabled).toBe(true);
    expect(policy.killSwitch).toEqual({ global: false, providers: [] });
    expect(policy.providers.map((provider) => provider.id)).toEqual([
      'greenhouse',
      'lever',
      'sample_employer',
      'manual',
    ]);

    const sample = policy.providers.find((provider) => provider.id === 'sample_employer');
    expect(sample?.tenants).toEqual([
      {
        tenant: 'acme-demo',
        capabilities: [
          { capability: 'discover', allowed: true, reason: null },
          { capability: 'readQuestions', allowed: true, reason: null },
          { capability: 'profileWrite', allowed: false, reason: 'capability_not_supported' },
          { capability: 'submit', allowed: true, reason: null },
          { capability: 'reconcile', allowed: true, reason: null },
        ],
      },
    ]);
    const greenhouse = policy.providers.find((provider) => provider.id === 'greenhouse');
    expect(greenhouse?.tenants).toEqual([
      {
        tenant: 'acmenetworks',
        capabilities: [
          { capability: 'discover', allowed: true, reason: null },
          { capability: 'readQuestions', allowed: false, reason: 'capability_not_supported' },
          { capability: 'profileWrite', allowed: false, reason: 'capability_not_supported' },
          { capability: 'submit', allowed: false, reason: 'capability_not_supported' },
          { capability: 'reconcile', allowed: false, reason: 'capability_not_supported' },
        ],
      },
    ]);
    expect(policy.providers.find((provider) => provider.id === 'manual')?.tenants).toEqual([]);
  });

  it('shows engaged kill switches and their effect', async () => {
    await engage('provider:sample_employer');
    let policy = await getPolicy(t.ctx, userId);
    expect(policy.killSwitch).toEqual({ global: false, providers: ['sample_employer'] });
    const sample = policy.providers.find((provider) => provider.id === 'sample_employer');
    expect(sample?.tenants[0]?.capabilities.every((entry) => !entry.allowed)).toBe(true);
    expect(sample?.tenants[0]?.capabilities.find((entry) => entry.capability === 'submit')?.reason).toBe(
      'kill_switch_engaged',
    );

    await engage('global');
    policy = await getPolicy(t.ctx, userId);
    expect(policy.killSwitch.global).toBe(true);

    const killed = withConfig({ features: { writesKillSwitch: true } });
    await t.ctx.db.delete(killSwitches);
    expect((await getPolicy(killed, userId)).killSwitch.global).toBe(true);
  });
});

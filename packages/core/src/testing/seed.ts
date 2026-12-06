import { EMPTY_GRANT_SCOPE, KILL_SWITCH_GLOBAL_SCOPE } from '@jaa/contracts';
import { killSwitches, providerGrants, sourceBoards, users } from '@jaa/db';
import { SEED } from '@jaa/fixtures/seed';
import type { SeedData } from '@jaa/fixtures/seed';
import { AppError } from '@jaa/platform';
import { and, eq, isNull } from 'drizzle-orm';

import type { AppContext } from '../context';

export interface SeedResult {
  /** Demo user ids by subject (`demo-candidate-1`, ...). */
  users: Record<string, string>;
  /** Board ids by `<provider>/<tenant>`. */
  boards: Record<string, string>;
}

/**
 * Applies the demo seed: the demo sign-in identities, the fixture boards (feeds and the sample
 * employer), the sample employer's fixture grants for the current environment, and a disengaged
 * global kill switch. Safe to run again: existing rows are updated, an operator's kill switch state is
 * left alone. Refuses in production.
 */
export async function seedDemo(ctx: AppContext, seed: SeedData = SEED): Promise<SeedResult> {
  if (ctx.config.env === 'production') {
    throw new AppError('feature_disabled', 'Demo data cannot be seeded in production.');
  }
  const now = ctx.clock.now();
  const result: SeedResult = { users: {}, boards: {} };

  await ctx.db.transaction(async (tx) => {
    for (const user of seed.users) {
      const [row] = await tx
        .insert(users)
        .values({
          issuer: seed.issuer,
          subject: user.subject,
          email: user.email,
          emailVerified: true,
          displayName: user.displayName,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [users.issuer, users.subject],
          set: { email: user.email, displayName: user.displayName, updatedAt: now },
        })
        .returning({ id: users.id });
      if (row !== undefined) result.users[user.subject] = row.id;
    }

    for (const board of [...seed.boards, seed.sampleEmployer]) {
      const values = {
        companyName: board.companyName,
        region: board.region,
        enabled: board.enabled,
        allowedUseNote: board.allowedUseNote,
        allowedUseConfirmedAt: now,
        isFixture: board.isFixture,
        refreshIntervalSeconds: board.refreshIntervalSeconds,
        updatedAt: now,
      };
      const [row] = await tx
        .insert(sourceBoards)
        .values({ provider: board.provider, tenant: board.tenant, ...values, createdAt: now })
        .onConflictDoUpdate({ target: [sourceBoards.provider, sourceBoards.tenant], set: values })
        .returning({ id: sourceBoards.id });
      if (row !== undefined) result.boards[`${board.provider}/${board.tenant}`] = row.id;
    }

    for (const grant of seed.grants) {
      const [live] = await tx
        .select({ id: providerGrants.id })
        .from(providerGrants)
        .where(
          and(
            eq(providerGrants.provider, grant.provider),
            eq(providerGrants.tenant, grant.tenant),
            eq(providerGrants.capability, grant.capability),
            eq(providerGrants.environment, ctx.config.env),
            isNull(providerGrants.revokedAt),
          ),
        )
        .limit(1);
      if (live !== undefined) continue;
      await tx.insert(providerGrants).values({
        provider: grant.provider,
        tenant: grant.tenant,
        capability: grant.capability,
        scope: { ...EMPTY_GRANT_SCOPE },
        environment: ctx.config.env,
        isFixture: grant.isFixture,
        grantedBy: grant.grantedBy,
        evidenceRef: grant.evidenceRef,
        grantedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }

    await tx
      .insert(killSwitches)
      .values({
        scope: KILL_SWITCH_GLOBAL_SCOPE,
        engaged: false,
        reason: '',
        updatedBy: 'seed',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: killSwitches.scope });
  });

  return result;
}

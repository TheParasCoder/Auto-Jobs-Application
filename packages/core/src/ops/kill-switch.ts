// Kill switches: `global` stops every outbound write, `provider:<id>` everything for one provider.
// The effective policy reads them on every decision, so a change takes effect without a restart.
import { KillSwitchScopeSchema } from '@jaa/contracts';
import type { KillSwitch, KillSwitchScope } from '@jaa/contracts';
import { killSwitches } from '@jaa/db';
import { AppError } from '@jaa/platform';
import { asc } from 'drizzle-orm';

import { writeAudit } from '../audit';
import type { AppContext } from '../context';

export const OPS_KILL_SWITCH_AUDIT_TYPES = { set: 'ops.kill_switch_set' } as const;

type KillSwitchRow = typeof killSwitches.$inferSelect;

function toKillSwitch(row: KillSwitchRow): KillSwitch {
  return {
    scope: row.scope as KillSwitchScope,
    engaged: row.engaged,
    reason: row.reason,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface SetKillSwitchInput {
  /** `global` or `provider:<id>`. */
  scope: string;
  engaged: boolean;
  /** Why (an incident reference). Kept with the switch; no personal data. */
  reason?: string;
  updatedBy: string;
}

/** Engages or releases a switch. Repeating the same call is harmless. */
export async function setKillSwitch(ctx: AppContext, input: SetKillSwitchInput): Promise<KillSwitch> {
  const scope = KillSwitchScopeSchema.safeParse(input.scope);
  if (!scope.success) {
    throw new AppError('validation_failed', 'Unknown kill switch. Use global or provider:<provider id>.', {
      details: { issues: [{ path: 'scope', message: 'Use global or provider:<provider id>.' }] },
    });
  }
  const updatedBy = input.updatedBy.trim().slice(0, 120);
  if (updatedBy === '') {
    throw new AppError('validation_failed', 'Say who is changing the switch.', {
      details: { issues: [{ path: 'updatedBy', message: 'Required.' }] },
    });
  }
  const reason = (input.reason ?? '').trim().slice(0, 300);
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    const values = { engaged: input.engaged, reason, updatedBy, updatedAt: now };
    const [row] = await tx
      .insert(killSwitches)
      .values({ scope: scope.data, ...values, createdAt: now })
      .onConflictDoUpdate({ target: killSwitches.scope, set: values })
      .returning();
    if (row === undefined) throw new AppError('internal_error');
    await writeAudit(tx, {
      userId: null,
      type: OPS_KILL_SWITCH_AUDIT_TYPES.set,
      meta: { scope: row.scope, engaged: row.engaged, by: updatedBy },
      at: now,
    });
    return toKillSwitch(row);
  });
}

export async function listKillSwitches(ctx: AppContext): Promise<KillSwitch[]> {
  const rows = await ctx.db.select().from(killSwitches).orderBy(asc(killSwitches.scope));
  return rows.map(toKillSwitch);
}

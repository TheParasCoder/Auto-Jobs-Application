import type { AuditMeta } from '@jaa/contracts';
import { auditEvents } from '@jaa/db';
import type { Db } from '@jaa/db';
import { sql } from 'drizzle-orm';

/** Audit event types written by the base services. Other slices add their own `<area>.<event>` names. */
export const AUDIT_TYPES = {
  signIn: 'auth.sign_in',
  refreshReuse: 'auth.refresh_reuse',
  logout: 'auth.logout',
  revokeAll: 'auth.revoke_all',
} as const;

export interface AuditInput {
  /** null for events that belong to no account (or whose account is gone). */
  userId: string | null;
  /** `<area>.<event>`, e.g. `auth.sign_in`. */
  type: string;
  /** Ids, codes and counts only. The row outlives the account, so never PII, tokens or free text. */
  meta?: AuditMeta;
  requestId?: string | null;
  /**
   * When it happened: pass `ctx.clock.now()`. Left out, the database clock is used, which tests
   * with a fake clock cannot control.
   */
  at?: Date;
}

/** Appends one audit event. Pass the transaction handle to commit it with the change it records. */
export async function writeAudit(db: Db, input: AuditInput): Promise<void> {
  await db.insert(auditEvents).values({
    userId: input.userId,
    type: input.type,
    at: input.at ?? sql`now()`,
    requestId: input.requestId ?? null,
    meta: input.meta ?? {},
    ...(input.at === undefined ? {} : { createdAt: input.at }),
  });
}

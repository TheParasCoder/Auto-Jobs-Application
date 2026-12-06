import { AuthRedeemBodySchema } from '@jaa/contracts';
import type { SessionTokens } from '@jaa/contracts';
import { authTransactions, users } from '@jaa/db';
import { AppError, constantTimeEqual, pkceChallenge, sha256Hex } from '@jaa/platform';
import { and, eq, isNull } from 'drizzle-orm';

import { AUDIT_TYPES, writeAudit } from '../audit';
import type { AppContext } from '../context';
import { createSession } from './sessions';

function handoffInvalid(): AppError {
  return new AppError('auth_handoff_invalid', 'This sign-in could not be completed. Start again.');
}

export interface RedeemMeta {
  /** The request's Origin header, already checked against the allowlist by the API. Stored with the session. */
  origin: string | null;
  requestId?: string | null;
}

/**
 * Exchanges the one-time handoff code for a session. The code is consumed first, in one statement, so
 * it works at most once and is burnt by any failed attempt; then it must be unexpired and the PKCE
 * verifier must hash (S256) to the challenge the extension sent at the start. Every failure is the
 * same `auth_handoff_invalid`.
 */
export async function redeemHandoff(
  ctx: AppContext,
  body: unknown,
  meta: RedeemMeta,
): Promise<SessionTokens> {
  const parsed = AuthRedeemBodySchema.safeParse(body);
  if (!parsed.success) throw handoffInvalid();
  const { code, codeVerifier } = parsed.data;
  const now = ctx.clock.now();

  const [tx] = await ctx.db
    .update(authTransactions)
    .set({ redeemedAt: now })
    .where(and(eq(authTransactions.handoffCodeHash, sha256Hex(code)), isNull(authTransactions.redeemedAt)))
    .returning();
  if (tx === undefined) throw handoffInvalid();

  const reject = async (reason: string): Promise<never> => {
    await ctx.db.update(authTransactions).set({ errorCode: reason }).where(eq(authTransactions.id, tx.id));
    ctx.logger.warn('handoff rejected', { authTransactionId: tx.id, reason });
    throw handoffInvalid();
  };
  if (tx.userId === null || tx.handoffExpiresAt === null) return reject('handoff_incomplete');
  if (now.getTime() >= tx.handoffExpiresAt.getTime()) return reject('handoff_expired');
  if (!constantTimeEqual(pkceChallenge(codeVerifier), tx.extCodeChallenge)) return reject('pkce_mismatch');

  const userId = tx.userId;
  const [user] = await ctx.db
    .select({ id: users.id, email: users.email, displayName: users.displayName, status: users.status })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (user === undefined || user.status !== 'active') return reject('user_not_active');

  const session = await ctx.db.transaction(async (db) => {
    const created = await createSession(ctx, db, { userId, clientOrigin: meta.origin });
    await writeAudit(db, {
      userId,
      type: AUDIT_TYPES.signIn,
      meta: { provider: tx.provider, sessionId: created.sessionId },
      requestId: meta.requestId ?? null,
      at: now,
    });
    return created;
  });
  ctx.logger.info('signed in', { userId, sessionId: session.sessionId, provider: tx.provider });

  return { ...session.tokens, user: { id: user.id, email: user.email, displayName: user.displayName } };
}

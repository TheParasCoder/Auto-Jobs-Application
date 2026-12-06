import { ACCESS_TOKEN_PREFIX, MAX_TOKEN_LENGTH, REFRESH_TOKEN_PREFIX } from '@jaa/contracts';
import type { ErrorCode, TokenPair } from '@jaa/contracts';
import { authRefreshTokens, authSessions, users } from '@jaa/db';
import type { Db } from '@jaa/db';
import { AppError, randomToken, sha256Hex } from '@jaa/platform';
import { and, eq, isNull } from 'drizzle-orm';

import { AUDIT_TYPES, writeAudit } from '../audit';
import type { AppContext } from '../context';

/** `auth_sessions.revoke_reason` values. */
export const SESSION_REVOKE_REASONS = {
  logout: 'logout',
  revokeAll: 'revoke_all',
  refreshReuse: 'refresh_reuse',
  accountDeleted: 'account_deleted',
} as const;

/** `last_used_at` is only written when it is at least this stale: not one write per request. */
const LAST_USED_WRITE_INTERVAL_MS = 60_000;

export interface RequestMeta {
  requestId?: string | null;
}

function earlier(a: Date, b: Date): Date {
  return a.getTime() <= b.getTime() ? a : b;
}

function sessionError(code: ErrorCode): AppError {
  return new AppError(
    code,
    code === 'refresh_reuse_detected' ? 'Your session has ended. Sign in again.' : undefined,
  );
}

function looksLikeToken(token: unknown, prefix: string): token is string {
  return typeof token === 'string' && token.length <= MAX_TOKEN_LENGTH && token.startsWith(prefix);
}

/**
 * Creates a session with its first access and refresh token. Only SHA-256 hashes are stored; the
 * plain tokens exist in this return value and nowhere else.
 */
export async function createSession(
  ctx: AppContext,
  db: Db,
  input: { userId: string; clientOrigin: string | null },
): Promise<{ sessionId: string; tokens: TokenPair }> {
  const now = ctx.clock.now();
  const { accessTokenTtlSeconds, refreshTokenTtlSeconds, sessionTtlSeconds } = ctx.config.auth;
  const sessionExpiresAt = new Date(now.getTime() + sessionTtlSeconds * 1000);
  const accessExpiresAt = earlier(new Date(now.getTime() + accessTokenTtlSeconds * 1000), sessionExpiresAt);
  const refreshExpiresAt = earlier(new Date(now.getTime() + refreshTokenTtlSeconds * 1000), sessionExpiresAt);
  const accessToken = randomToken(ACCESS_TOKEN_PREFIX);
  const refreshToken = randomToken(REFRESH_TOKEN_PREFIX);

  const [session] = await db
    .insert(authSessions)
    .values({
      userId: input.userId,
      accessTokenHash: sha256Hex(accessToken),
      accessExpiresAt,
      expiresAt: sessionExpiresAt,
      lastUsedAt: now,
      clientOrigin: input.clientOrigin,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: authSessions.id });
  if (session === undefined) throw new AppError('internal_error');
  await db.insert(authRefreshTokens).values({
    sessionId: session.id,
    tokenHash: sha256Hex(refreshToken),
    expiresAt: refreshExpiresAt,
    createdAt: now,
  });
  return {
    sessionId: session.id,
    tokens: {
      accessToken,
      accessExpiresAt: accessExpiresAt.toISOString(),
      refreshToken,
      refreshExpiresAt: refreshExpiresAt.toISOString(),
    },
  };
}

async function revokeSession(db: Db, sessionId: string, reason: string, now: Date): Promise<string | null> {
  const [row] = await db
    .update(authSessions)
    .set({ revokedAt: now, revokeReason: reason, updatedAt: now })
    .where(and(eq(authSessions.id, sessionId), isNull(authSessions.revokedAt)))
    .returning({ userId: authSessions.userId });
  return row?.userId ?? null;
}

type RefreshResult = { ok: true; tokens: TokenPair } | { ok: false; code: ErrorCode };

/**
 * Rotates a refresh token: the presented token is marked used and a new access + refresh pair is
 * issued. A token that was already used is a sign of theft: the whole session is revoked, the event
 * is audited and the caller gets `refresh_reuse_detected`.
 */
export async function refreshSession(
  ctx: AppContext,
  refreshToken: string,
  meta: RequestMeta = {},
): Promise<TokenPair> {
  if (!looksLikeToken(refreshToken, REFRESH_TOKEN_PREFIX)) throw sessionError('unauthenticated');
  const tokenHash = sha256Hex(refreshToken);
  const now = ctx.clock.now();

  // Failures are returned, not thrown, so that a revocation made on the way is committed.
  const result = await ctx.db.transaction(async (tx): Promise<RefreshResult> => {
    const [row] = await tx
      .select({
        tokenId: authRefreshTokens.id,
        tokenExpiresAt: authRefreshTokens.expiresAt,
        usedAt: authRefreshTokens.usedAt,
        sessionId: authSessions.id,
        userId: authSessions.userId,
        sessionExpiresAt: authSessions.expiresAt,
        revokedAt: authSessions.revokedAt,
        userStatus: users.status,
      })
      .from(authRefreshTokens)
      .innerJoin(authSessions, eq(authSessions.id, authRefreshTokens.sessionId))
      .innerJoin(users, eq(users.id, authSessions.userId))
      .where(eq(authRefreshTokens.tokenHash, tokenHash))
      .limit(1);
    if (row === undefined) return { ok: false, code: 'unauthenticated' };
    if (row.revokedAt !== null || row.userStatus !== 'active') return { ok: false, code: 'session_revoked' };

    const reuse = async (): Promise<RefreshResult> => {
      await revokeSession(tx, row.sessionId, SESSION_REVOKE_REASONS.refreshReuse, now);
      await writeAudit(tx, {
        userId: row.userId,
        type: AUDIT_TYPES.refreshReuse,
        meta: { sessionId: row.sessionId },
        requestId: meta.requestId ?? null,
        at: now,
      });
      return { ok: false, code: 'refresh_reuse_detected' };
    };
    if (row.usedAt !== null) return reuse();
    if (now.getTime() >= row.tokenExpiresAt.getTime() || now.getTime() >= row.sessionExpiresAt.getTime()) {
      return { ok: false, code: 'session_expired' };
    }

    // The conditional update is the one-time gate: of two concurrent presentations only one gets the row.
    const marked = await tx
      .update(authRefreshTokens)
      .set({ usedAt: now })
      .where(and(eq(authRefreshTokens.id, row.tokenId), isNull(authRefreshTokens.usedAt)))
      .returning({ id: authRefreshTokens.id });
    if (marked.length === 0) return reuse();

    const { accessTokenTtlSeconds, refreshTokenTtlSeconds } = ctx.config.auth;
    const accessExpiresAt = earlier(
      new Date(now.getTime() + accessTokenTtlSeconds * 1000),
      row.sessionExpiresAt,
    );
    const refreshExpiresAt = earlier(
      new Date(now.getTime() + refreshTokenTtlSeconds * 1000),
      row.sessionExpiresAt,
    );
    const accessToken = randomToken(ACCESS_TOKEN_PREFIX);
    const nextRefreshToken = randomToken(REFRESH_TOKEN_PREFIX);
    const [next] = await tx
      .insert(authRefreshTokens)
      .values({
        sessionId: row.sessionId,
        tokenHash: sha256Hex(nextRefreshToken),
        expiresAt: refreshExpiresAt,
        createdAt: now,
      })
      .returning({ id: authRefreshTokens.id });
    if (next === undefined) throw new AppError('internal_error');
    await tx
      .update(authRefreshTokens)
      .set({ replacedBy: next.id })
      .where(eq(authRefreshTokens.id, row.tokenId));
    await tx
      .update(authSessions)
      .set({ accessTokenHash: sha256Hex(accessToken), accessExpiresAt, lastUsedAt: now, updatedAt: now })
      .where(eq(authSessions.id, row.sessionId));
    return {
      ok: true,
      tokens: {
        accessToken,
        accessExpiresAt: accessExpiresAt.toISOString(),
        refreshToken: nextRefreshToken,
        refreshExpiresAt: refreshExpiresAt.toISOString(),
      },
    };
  });

  if (!result.ok) {
    if (result.code === 'refresh_reuse_detected') ctx.logger.warn('refresh token reuse: session revoked');
    throw sessionError(result.code);
  }
  return result.tokens;
}

/** Revokes one session (the caller's own: the id comes from `authenticateAccessToken`). Idempotent. */
export async function logout(ctx: AppContext, sessionId: string, meta: RequestMeta = {}): Promise<void> {
  const now = ctx.clock.now();
  await ctx.db.transaction(async (tx) => {
    const userId = await revokeSession(tx, sessionId, SESSION_REVOKE_REASONS.logout, now);
    if (userId === null) return;
    await writeAudit(tx, {
      userId,
      type: AUDIT_TYPES.logout,
      meta: { sessionId },
      requestId: meta.requestId ?? null,
      at: now,
    });
  });
}

/** Revokes every live session of the user, including the one that asked. */
export async function revokeAllSessions(
  ctx: AppContext,
  userId: string,
  meta: RequestMeta = {},
): Promise<void> {
  const now = ctx.clock.now();
  await ctx.db.transaction(async (tx) => {
    const revoked = await tx
      .update(authSessions)
      .set({ revokedAt: now, revokeReason: SESSION_REVOKE_REASONS.revokeAll, updatedAt: now })
      .where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt)))
      .returning({ id: authSessions.id });
    await writeAudit(tx, {
      userId,
      type: AUDIT_TYPES.revokeAll,
      meta: { sessions: revoked.length },
      requestId: meta.requestId ?? null,
      at: now,
    });
  });
}

/**
 * Resolves a bearer access token to its user and session. This is the only source of the user id a
 * request acts as. `session_expired` tells the client to refresh; `session_revoked` to sign in again.
 */
export async function authenticateAccessToken(
  ctx: AppContext,
  token: string,
): Promise<{ userId: string; sessionId: string }> {
  if (!looksLikeToken(token, ACCESS_TOKEN_PREFIX)) throw sessionError('unauthenticated');
  const [row] = await ctx.db
    .select({
      sessionId: authSessions.id,
      userId: authSessions.userId,
      accessExpiresAt: authSessions.accessExpiresAt,
      expiresAt: authSessions.expiresAt,
      lastUsedAt: authSessions.lastUsedAt,
      revokedAt: authSessions.revokedAt,
      userStatus: users.status,
    })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(eq(authSessions.accessTokenHash, sha256Hex(token)))
    .limit(1);
  // A rotated-out access token is simply unknown: the client refreshes or signs in again.
  if (row === undefined) throw sessionError('unauthenticated');
  if (row.revokedAt !== null || row.userStatus !== 'active') throw sessionError('session_revoked');
  const now = ctx.clock.now();
  if (now.getTime() >= row.expiresAt.getTime() || now.getTime() >= row.accessExpiresAt.getTime()) {
    throw sessionError('session_expired');
  }
  if (now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_WRITE_INTERVAL_MS) {
    await ctx.db
      .update(authSessions)
      .set({ lastUsedAt: now, updatedAt: now })
      .where(eq(authSessions.id, row.sessionId));
  }
  return { userId: row.userId, sessionId: row.sessionId };
}

import { users } from '@jaa/db';
import { pkceChallenge, randomToken } from '@jaa/platform';
import { desc, eq, sql } from 'drizzle-orm';

import {
  authenticateAccessToken,
  completeDevLogin,
  createSession,
  DEV_AUTH_ISSUER,
  devAuthAllowed,
  redeemHandoff,
  startAuth,
} from '../auth';
import type { AppContext } from '../context';

export interface SignedIn {
  userId: string;
  sessionId: string;
  accessToken: string;
  refreshToken: string;
}

export interface CreateUserInput {
  /** Default: a random subject. */
  subject?: string;
  /** Default: `<subject>@example.test`. */
  email?: string;
  displayName?: string | null;
  /** Default: the dev sign-in issuer, so `signInAs` can use the real dev flow. */
  issuer?: string;
}

/** Inserts a user (a synthetic identity; no profile, like a first sign-in). */
export async function createUser(
  ctx: AppContext,
  input: CreateUserInput = {},
): Promise<{ userId: string; subject: string; email: string }> {
  const now = ctx.clock.now();
  const subject = input.subject ?? `test-user-${randomToken('', 16).slice(0, 12).toLowerCase()}`;
  const email = input.email ?? `${subject}@example.test`;
  const [row] = await ctx.db
    .insert(users)
    .values({
      issuer: input.issuer ?? DEV_AUTH_ISSUER,
      subject,
      email,
      emailVerified: true,
      displayName: input.displayName === undefined ? 'Test User' : input.displayName,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: users.id });
  if (row === undefined) throw new Error('createUser: insert returned no row');
  return { userId: row.id, subject, email };
}

function hiddenState(html: string): string {
  const match = /name="state" value="([^"]+)"/.exec(html);
  if (match?.[1] === undefined) throw new Error('signInAs: the dev sign-in page has no transaction field');
  return match[1];
}

/**
 * Signs a user in and returns a real session. For a dev-issuer user (the seeded demo accounts, or one
 * made by `createUser`) with dev sign-in enabled this walks the real flow: start page, form post,
 * handoff redeem with PKCE. Otherwise the session is created directly through the session service.
 */
export async function signInAs(ctx: AppContext, subject: string): Promise<SignedIn> {
  const [user] = await ctx.db
    .select({ id: users.id, issuer: users.issuer })
    .from(users)
    .where(eq(users.subject, subject))
    // The dev identity wins when the same subject exists under two issuers.
    .orderBy(desc(sql`${users.issuer} = ${DEV_AUTH_ISSUER}`))
    .limit(1);
  if (user === undefined) throw new Error(`signInAs: no user with subject ${subject}`);

  const redirectUri = ctx.config.auth.allowedExtensionRedirects[0];
  if (user.issuer !== DEV_AUTH_ISSUER || !devAuthAllowed(ctx.config) || redirectUri === undefined) {
    const direct = await createSession(ctx, ctx.db, { userId: user.id, clientOrigin: null });
    return {
      userId: user.id,
      sessionId: direct.sessionId,
      accessToken: direct.tokens.accessToken,
      refreshToken: direct.tokens.refreshToken,
    };
  }

  const codeVerifier = randomToken('', 48);
  const extState = randomToken('', 24);
  const started = await startAuth(ctx, 'dev', {
    redirect_uri: redirectUri,
    state: extState,
    code_challenge: pkceChallenge(codeVerifier),
    code_challenge_method: 'S256',
  });
  if (started.kind !== 'html') throw new Error('signInAs: unexpected start result');
  const accessCode = ctx.config.auth.devAccessCode;
  const { location } = await completeDevLogin(
    ctx,
    { tx: hiddenState(started.html), subject, ...(accessCode === null ? {} : { accessCode }) },
    started.bindingCookie.value,
  );
  const code = new URL(location).searchParams.get('code');
  if (code === null) throw new Error('signInAs: the dev sign-in was refused');
  const session = await redeemHandoff(
    ctx,
    { code, codeVerifier },
    { origin: ctx.config.security.allowedOrigins[0] ?? null },
  );
  // Resolving the new access token proves the session works and yields its id.
  const { sessionId } = await authenticateAccessToken(ctx, session.accessToken);
  return { userId: user.id, sessionId, accessToken: session.accessToken, refreshToken: session.refreshToken };
}

import { SessionTokensSchema } from '@jaa/contracts';
import { auditEvents, authSessions, authTransactions, users } from '@jaa/db';
import { MOCK_OIDC_DEFAULT_USERS } from '@jaa/fixtures/oidc';
import type { MockOidcBadTokenMode } from '@jaa/fixtures/oidc';
import { pkceChallenge, randomToken, sha256Hex } from '@jaa/platform';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestContext, TEST_OIDC_CLIENT } from '../testing';
import type { TestContext } from '../testing';
import {
  authenticateAccessToken,
  completeDevLogin,
  completeGoogleCallback,
  getMe,
  googleRedirectUri,
  listAuthProviders,
  redeemHandoff,
  startAuth,
} from './index';
import {
  extensionRedirect,
  extensionSide,
  googleSignIn,
  googleUntilCallback,
  visitProvider,
} from './testing/flow';

const UNVERIFIED = {
  sub: '110000000000000000004',
  email: 'unverified.person@example.com',
  name: 'Unverified Person',
  emailVerified: false,
};
const ONLY_BAD_TOKENS = { sub: '110000000000000000003', email: 'meera.nair@example.com', name: 'Meera Nair' };

let t: TestContext;
const origin = (): string => t.ctx.config.security.allowedOrigins[0] ?? '';

function oidc() {
  if (t.servers.oidc === null) throw new Error('mock OIDC not started');
  return t.servers.oidc;
}

beforeAll(async () => {
  t = await createTestContext({ oidc: { users: [...MOCK_OIDC_DEFAULT_USERS, ONLY_BAD_TOKENS, UNVERIFIED] } });
});
afterAll(async () => {
  await t.close();
});
beforeEach(() => {
  oidc().control.reset();
  t.logger.clear();
});

async function transactionByState(state: string) {
  const [row] = await t.ctx.db
    .select()
    .from(authTransactions)
    .where(eq(authTransactions.stateHash, sha256Hex(state)));
  if (row === undefined) throw new Error('transaction not found');
  return row;
}

describe('Google sign-in', () => {
  it('offers Google and the demo sign-in when both are configured', async () => {
    expect(await listAuthProviders(t.ctx)).toEqual({
      providers: [
        { id: 'google', displayName: 'Google', startPath: '/v1/auth/google/start' },
        { id: 'dev', displayName: 'Demo account', startPath: '/v1/auth/dev/start' },
      ],
    });
  });

  it('runs the whole flow: start, callback, redeem, me', async () => {
    const ext = extensionSide(t.ctx);
    const started = await startAuth(t.ctx, 'google', ext.query);
    if (started.kind !== 'redirect') throw new Error('expected a redirect');

    // 1. The redirect to the provider: exactly the registered callback, PKCE, nonce, no extras.
    const authorize = new URL(started.location);
    expect(`${authorize.origin}${authorize.pathname}`).toBe(`${oidc().issuer}/authorize`);
    const sent = Object.fromEntries(authorize.searchParams.entries());
    expect(sent).toMatchObject({
      response_type: 'code',
      client_id: TEST_OIDC_CLIENT.clientId,
      redirect_uri: 'http://localhost:8787/v1/auth/google/callback',
      scope: 'openid email profile',
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    expect(sent['redirect_uri']).toBe(googleRedirectUri(t.ctx.config));
    expect(sent['access_type']).toBeUndefined();
    expect(sent['client_secret']).toBeUndefined();
    expect(sent['state']).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sent['state']).not.toBe(ext.extState);
    expect(sent['code_challenge']).not.toBe(ext.query.code_challenge);
    expect(started.bindingCookie.maxAgeSeconds).toBe(t.ctx.config.auth.transactionTtlSeconds);

    // The transaction stores hashes, never the state or the cookie value.
    const state = sent['state'] ?? '';
    const stored = await transactionByState(state);
    expect(stored).toMatchObject({
      provider: 'google',
      nonce: sent['nonce'],
      extRedirectUri: ext.query.redirect_uri,
      extState: ext.extState,
      extCodeChallenge: ext.query.code_challenge,
      browserBindingHash: sha256Hex(started.bindingCookie.value),
      stateConsumedAt: null,
      userId: null,
      handoffCodeHash: null,
    });
    expect(JSON.stringify(stored)).not.toContain(state);
    expect(JSON.stringify(stored)).not.toContain(started.bindingCookie.value);
    expect(stored.expiresAt.getTime() - t.clock.now().getTime()).toBe(
      t.ctx.config.auth.transactionTtlSeconds * 1000,
    );

    // 2. The provider sends the browser back; our callback hands off to the extension.
    const response = await visitProvider(started.location);
    expect(response.state).toBe(state);
    const { location } = await completeGoogleCallback(t.ctx, response, started.bindingCookie.value);
    const back = extensionRedirect(location);
    expect(back.base).toBe(ext.query.redirect_uri);
    // Nothing but the one-time code and the extension's own state: no tokens, no e-mail.
    expect(Object.keys(back.params).sort()).toEqual(['code', 'state']);
    expect(back.params['state']).toBe(ext.extState);
    const code = back.params['code'] ?? '';
    const afterCallback = await transactionByState(state);
    expect(afterCallback.handoffCodeHash).toBe(sha256Hex(code));
    expect(afterCallback.stateConsumedAt).not.toBeNull();
    expect((afterCallback.handoffExpiresAt?.getTime() ?? 0) - t.clock.now().getTime()).toBe(
      t.ctx.config.auth.handoffCodeTtlSeconds * 1000,
    );

    // 3. The extension redeems the code with its PKCE verifier.
    const session = SessionTokensSchema.parse(
      await redeemHandoff(
        t.ctx,
        { code, codeVerifier: ext.codeVerifier },
        { origin: origin(), requestId: 'req-1' },
      ),
    );
    expect(session.accessToken).toMatch(/^jaa_at_[A-Za-z0-9_-]{43}$/);
    expect(session.refreshToken).toMatch(/^jaa_rt_[A-Za-z0-9_-]{43}$/);
    expect(session.user).toMatchObject({ email: 'asha.verma@example.com', displayName: 'Asha Verma' });
    const { accessTokenTtlSeconds, refreshTokenTtlSeconds } = t.ctx.config.auth;
    expect(Date.parse(session.accessExpiresAt) - t.clock.now().getTime()).toBe(accessTokenTtlSeconds * 1000);
    expect(Date.parse(session.refreshExpiresAt) - t.clock.now().getTime()).toBe(
      refreshTokenTtlSeconds * 1000,
    );

    // 4. The access token resolves to the user; `me` shows a fresh account.
    const auth = await authenticateAccessToken(t.ctx, session.accessToken);
    expect(auth.userId).toBe(session.user.id);
    expect(await getMe(t.ctx, auth.userId)).toEqual({
      user: session.user,
      onboarding: {
        hasParsedCv: false,
        activeCvId: null,
        hasApprovedProfile: false,
        questionnaireComplete: false,
        complete: false,
      },
      env: 'test',
      features: { submissionsEnabled: true, devAuth: true },
    });

    // The account is keyed by issuer + subject; the session stores a hash and the origin.
    const [user] = await t.ctx.db.select().from(users).where(eq(users.id, auth.userId));
    expect(user).toMatchObject({
      issuer: oidc().issuer,
      subject: MOCK_OIDC_DEFAULT_USERS[0]?.sub,
      emailVerified: true,
      status: 'active',
    });
    const [stored2] = await t.ctx.db.select().from(authSessions).where(eq(authSessions.id, auth.sessionId));
    expect(stored2).toMatchObject({
      accessTokenHash: sha256Hex(session.accessToken),
      clientOrigin: origin(),
    });
    expect(JSON.stringify(stored2)).not.toContain(session.accessToken);

    const audit = await t.ctx.db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.userId, auth.userId), eq(auditEvents.type, 'auth.sign_in')));
    expect(audit.at(-1)).toMatchObject({
      requestId: 'req-1',
      meta: { provider: 'google', sessionId: auth.sessionId },
    });

    // Nothing secret or personal was even handed to the logger.
    const logged = t.logger.rawText();
    for (const secret of [
      session.accessToken,
      session.refreshToken,
      code,
      state,
      started.bindingCookie.value,
      ext.codeVerifier,
    ]) {
      expect(logged).not.toContain(secret);
    }
    expect(logged).not.toContain('example.com');
    expect(logged).not.toContain('Asha');
  });

  it('signs the same Google identity into the same account, and another identity into another', async () => {
    const first = await googleSignIn(t.ctx);
    const again = await googleSignIn(t.ctx);
    oidc().control.selectUser(MOCK_OIDC_DEFAULT_USERS[1]?.sub ?? '');
    const other = await googleSignIn(t.ctx);
    expect(again.user.id).toBe(first.user.id);
    expect(again.accessToken).not.toBe(first.accessToken);
    expect(other.user.id).not.toBe(first.user.id);
    expect(other.user.email).toBe('rohan.mehta@example.com');
    // The seeded demo account with the same e-mail is a different account: e-mail is never the key.
    expect(first.user.id).not.toBe(t.seeded.users['demo-candidate-1']);
  });

  it('works when the HTTP layer passes only code and state (no iss parameter)', async () => {
    const leg = await googleUntilCallback(t.ctx);
    const { location } = await completeGoogleCallback(
      t.ctx,
      { code: leg.response.code, state: leg.response.state },
      leg.started.bindingCookie.value,
    );
    expect(extensionRedirect(location).params['code']).toBeDefined();
  });

  it('refuses an authorization response that names another issuer', async () => {
    const leg = await googleUntilCallback(t.ctx);
    const { location } = await completeGoogleCallback(
      t.ctx,
      { ...leg.response, iss: 'https://attacker.example.test' },
      leg.started.bindingCookie.value,
    );
    expect(extensionRedirect(location).params).toEqual({
      error: 'auth_provider_error',
      state: leg.ext.extState,
    });
  });
});

describe('start is refused', () => {
  async function transactionCount(): Promise<number> {
    return (await t.ctx.db.select({ id: authTransactions.id }).from(authTransactions)).length;
  }

  it.each([
    ['another extension', 'https://ponmlkjihgfedcbaponmlkjihgfedcba.chromiumapp.org/auth'],
    ['a different path', 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/other'],
    ['a trailing slash', 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/auth/'],
    [
      'an added query',
      'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/auth?next=https://evil.example.test',
    ],
    ['an attacker site', 'https://evil.example.test/auth'],
    ['a javascript URL', 'javascript:alert(1)'],
  ])('when the redirect is %s', async (_label, redirectUri) => {
    const before = await transactionCount();
    for (const provider of ['google', 'dev'] as const) {
      await expect(
        startAuth(t.ctx, provider, extensionSide(t.ctx, { redirect_uri: redirectUri }).query),
      ).rejects.toMatchObject({ code: 'redirect_not_allowed', httpStatus: 400 });
    }
    expect(await transactionCount()).toBe(before);
    // The provider was never contacted on behalf of a foreign redirect.
    expect(oidc().control.stats().authorize).toBe(0);
  });

  it.each([
    ['a plain challenge method', { code_challenge_method: 'plain' }],
    ['a short state', { state: 'short' }],
    ['a state with other characters', { state: 'has spaces and <tags> in it!!' }],
    ['a challenge of the wrong length', { code_challenge: 'abc' }],
    ['an empty redirect', { redirect_uri: '' }],
  ])('when the request has %s', async (_label, patch) => {
    const before = await transactionCount();
    await expect(startAuth(t.ctx, 'google', extensionSide(t.ctx, patch).query)).rejects.toMatchObject({
      code: 'validation_failed',
    });
    expect(await transactionCount()).toBe(before);
  });

  it('when Google sign-in is not configured', async () => {
    const without = { ...t.ctx, config: { ...t.ctx.config, auth: { ...t.ctx.config.auth, google: null } } };
    await expect(startAuth(without, 'google', extensionSide(t.ctx).query)).rejects.toMatchObject({
      code: 'feature_disabled',
    });
    await expect(completeGoogleCallback(without, { code: 'x', state: 'y' }, 'z')).rejects.toMatchObject({
      code: 'feature_disabled',
    });
    expect((await listAuthProviders(without)).providers.map((provider) => provider.id)).toEqual(['dev']);
  });
});

describe('callback is refused without a redirect', () => {
  it('for an unknown or missing state', async () => {
    await expect(
      completeGoogleCallback(t.ctx, { code: 'abc', state: randomToken('') }, 'cookie'),
    ).rejects.toMatchObject({
      code: 'auth_state_invalid',
      httpStatus: 400,
    });
    await expect(completeGoogleCallback(t.ctx, { code: 'abc' }, 'cookie')).rejects.toMatchObject({
      code: 'auth_state_invalid',
    });
    await expect(completeGoogleCallback(t.ctx, { error: 'access_denied' }, null)).rejects.toMatchObject({
      code: 'auth_state_invalid',
    });
  });

  it('when the state is used a second time', async () => {
    const leg = await googleUntilCallback(t.ctx);
    const first = await completeGoogleCallback(t.ctx, leg.response, leg.started.bindingCookie.value);
    expect(extensionRedirect(first.location).params['code']).toBeDefined();
    const tokenRequests = oidc().control.stats().token;
    await expect(
      completeGoogleCallback(t.ctx, leg.response, leg.started.bindingCookie.value),
    ).rejects.toMatchObject({ code: 'auth_state_invalid' });
    // Rejected before anything was sent to the provider.
    expect(oidc().control.stats().token).toBe(tokenRequests);
  });

  it('when the transaction has expired', async () => {
    const leg = await googleUntilCallback(t.ctx);
    t.clock.advance(t.ctx.config.auth.transactionTtlSeconds * 1000);
    await expect(
      completeGoogleCallback(t.ctx, leg.response, leg.started.bindingCookie.value),
    ).rejects.toMatchObject({ code: 'auth_state_invalid' });
    expect(oidc().control.stats().token).toBe(0);
  });

  it('when the browser does not hold the binding cookie of the attempt', async () => {
    const victim = await googleUntilCallback(t.ctx);
    const attacker = await googleUntilCallback(t.ctx);
    // Login CSRF: the attacker's code and state arrive in the victim's browser.
    await expect(
      completeGoogleCallback(t.ctx, attacker.response, victim.started.bindingCookie.value),
    ).rejects.toMatchObject({ code: 'auth_state_invalid' });
    await expect(completeGoogleCallback(t.ctx, victim.response, null)).rejects.toMatchObject({
      code: 'auth_state_invalid',
    });
    expect(oidc().control.stats().token).toBe(0);
    // The state was burnt by the failed attempt: the right cookie no longer helps.
    await expect(
      completeGoogleCallback(t.ctx, attacker.response, attacker.started.bindingCookie.value),
    ).rejects.toMatchObject({ code: 'auth_state_invalid' });
    expect((await transactionByState(attacker.response.state ?? '')).errorCode).toBe('binding_mismatch');
  });

  it('when a dev transaction is presented to the Google callback, or the reverse', async () => {
    const ext = extensionSide(t.ctx);
    const dev = await startAuth(t.ctx, 'dev', ext.query);
    if (dev.kind !== 'html') throw new Error('expected html');
    const devState = /name="state" value="([^"]+)"/.exec(dev.html)?.[1] ?? '';
    await expect(
      completeGoogleCallback(t.ctx, { code: 'abc', state: devState }, dev.bindingCookie.value),
    ).rejects.toMatchObject({ code: 'auth_state_invalid' });

    const google = await googleUntilCallback(t.ctx);
    await expect(
      completeDevLogin(
        t.ctx,
        { tx: google.response.state ?? '', subject: 'demo-candidate-1' },
        google.started.bindingCookie.value,
      ),
    ).rejects.toMatchObject({ code: 'auth_state_invalid' });
  });
});

describe('callback ends in an error redirect to the extension', () => {
  it('when the candidate cancels at the provider', async () => {
    oidc().control.denyNextConsent();
    const leg = await googleUntilCallback(t.ctx);
    expect(leg.response.error).toBe('access_denied');
    const { location } = await completeGoogleCallback(t.ctx, leg.response, leg.started.bindingCookie.value);
    const back = extensionRedirect(location);
    expect(back.base).toBe(leg.ext.query.redirect_uri);
    expect(back.params).toEqual({ error: 'auth_cancelled', state: leg.ext.extState });
    expect(oidc().control.stats().token).toBe(0);
  });

  const BAD_TOKENS: [MockOidcBadTokenMode, string, string][] = [
    ['wrong_nonce', 'auth_provider_error', 'OAUTH_JWT_CLAIM_COMPARISON_FAILED'],
    ['wrong_audience', 'auth_provider_error', 'OAUTH_JWT_CLAIM_COMPARISON_FAILED'],
    ['wrong_issuer', 'auth_provider_error', 'OAUTH_JWT_CLAIM_COMPARISON_FAILED'],
    ['bad_signature', 'auth_provider_error', 'OAUTH_INVALID_RESPONSE'],
    ['rotated_key', 'auth_provider_error', 'OAUTH_KEY_SELECTION_FAILED'],
    ['expired', 'auth_provider_error', 'OAUTH_JWT_TIMESTAMP_CHECK_FAILED'],
    ['email_unverified', 'email_not_verified', 'email_not_verified'],
  ];

  it.each(BAD_TOKENS)('when the ID token is %s', async (mode, expected, reason) => {
    oidc().control.selectUser(ONLY_BAD_TOKENS.sub);
    oidc().control.failNextIdToken(mode);
    const leg = await googleUntilCallback(t.ctx);
    const { location } = await completeGoogleCallback(t.ctx, leg.response, leg.started.bindingCookie.value);
    expect(oidc().control.stats().idTokens).toBe(1);
    expect(extensionRedirect(location).params).toEqual({ error: expected, state: leg.ext.extState });

    // No account, no handoff code, and the reason is on record as a code.
    expect(await t.ctx.db.select().from(users).where(eq(users.subject, ONLY_BAD_TOKENS.sub))).toHaveLength(0);
    const tx = await transactionByState(leg.response.state ?? '');
    expect(tx.handoffCodeHash).toBeNull();
    expect(tx.userId).toBeNull();
    // Each token is refused for its own defect, not by accident.
    expect(tx.errorCode).toBe(reason);
    // The rejected token's claims never reach the log.
    expect(t.logger.rawText()).not.toContain('example.com');
    expect(t.logger.rawText()).not.toContain(oidc().control.lastIdToken() ?? 'no-token');
  });

  it('when the provider account has no verified e-mail address', async () => {
    oidc().control.selectUser(UNVERIFIED.sub);
    const leg = await googleUntilCallback(t.ctx);
    const { location } = await completeGoogleCallback(t.ctx, leg.response, leg.started.bindingCookie.value);
    expect(extensionRedirect(location).params).toEqual({
      error: 'email_not_verified',
      state: leg.ext.extState,
    });
    expect(await t.ctx.db.select().from(users).where(eq(users.subject, UNVERIFIED.sub))).toHaveLength(0);
  });

  it('when the authorization code is not accepted by the provider', async () => {
    const leg = await googleUntilCallback(t.ctx);
    const { location } = await completeGoogleCallback(
      t.ctx,
      { ...leg.response, code: 'not-the-code-the-provider-issued' },
      leg.started.bindingCookie.value,
    );
    expect(extensionRedirect(location).params).toEqual({
      error: 'auth_provider_error',
      state: leg.ext.extState,
    });
  });

  it('when the account is being deleted', async () => {
    const session = await googleSignIn(t.ctx);
    await t.ctx.db.update(users).set({ status: 'deleting' }).where(eq(users.id, session.user.id));
    try {
      const leg = await googleUntilCallback(t.ctx);
      const { location } = await completeGoogleCallback(t.ctx, leg.response, leg.started.bindingCookie.value);
      expect(extensionRedirect(location).params).toEqual({ error: 'forbidden', state: leg.ext.extState });
    } finally {
      await t.ctx.db.update(users).set({ status: 'active' }).where(eq(users.id, session.user.id));
    }
  });
});

describe('handoff redeem is refused', () => {
  async function handoff() {
    const leg = await googleUntilCallback(t.ctx);
    const { location } = await completeGoogleCallback(t.ctx, leg.response, leg.started.bindingCookie.value);
    return { code: extensionRedirect(location).params['code'] ?? '', codeVerifier: leg.ext.codeVerifier };
  }
  const meta = { origin: null };

  it('when the code is used twice', async () => {
    const body = await handoff();
    await redeemHandoff(t.ctx, body, meta);
    await expect(redeemHandoff(t.ctx, body, meta)).rejects.toMatchObject({
      code: 'auth_handoff_invalid',
      httpStatus: 400,
    });
  });

  it('when the PKCE verifier is wrong, and the code is burnt by the attempt', async () => {
    const body = await handoff();
    const sessionsBefore = (await t.ctx.db.select({ id: authSessions.id }).from(authSessions)).length;
    const wrong = randomToken('', 48);
    expect(pkceChallenge(wrong)).not.toBe(pkceChallenge(body.codeVerifier));
    await expect(redeemHandoff(t.ctx, { code: body.code, codeVerifier: wrong }, meta)).rejects.toMatchObject({
      code: 'auth_handoff_invalid',
    });
    // An interceptor's failed try costs the real extension its code, never the other way round.
    await expect(redeemHandoff(t.ctx, body, meta)).rejects.toMatchObject({ code: 'auth_handoff_invalid' });
    expect((await t.ctx.db.select({ id: authSessions.id }).from(authSessions)).length).toBe(sessionsBefore);
  });

  it('when the code has expired', async () => {
    const body = await handoff();
    t.clock.advance(t.ctx.config.auth.handoffCodeTtlSeconds * 1000);
    await expect(redeemHandoff(t.ctx, body, meta)).rejects.toMatchObject({ code: 'auth_handoff_invalid' });
  });

  it('accepts the code just before it expires', async () => {
    const body = await handoff();
    t.clock.advance(t.ctx.config.auth.handoffCodeTtlSeconds * 1000 - 1);
    await expect(redeemHandoff(t.ctx, body, meta)).resolves.toMatchObject({
      user: { email: 'asha.verma@example.com' },
    });
  });

  it('when the code is unknown or the body is malformed', async () => {
    const body = await handoff();
    await expect(
      redeemHandoff(t.ctx, { code: randomToken(''), codeVerifier: body.codeVerifier }, meta),
    ).rejects.toMatchObject({ code: 'auth_handoff_invalid' });
    await expect(redeemHandoff(t.ctx, { code: body.code }, meta)).rejects.toMatchObject({
      code: 'auth_handoff_invalid',
    });
    await expect(redeemHandoff(t.ctx, null, meta)).rejects.toMatchObject({ code: 'auth_handoff_invalid' });
    // A malformed request names no code, so the real one still works.
    await expect(redeemHandoff(t.ctx, body, meta)).resolves.toBeDefined();
  });

  it('when the state of the callback is offered as a handoff code', async () => {
    const leg = await googleUntilCallback(t.ctx);
    await completeGoogleCallback(t.ctx, leg.response, leg.started.bindingCookie.value);
    await expect(
      redeemHandoff(t.ctx, { code: leg.response.state ?? '', codeVerifier: leg.ext.codeVerifier }, meta),
    ).rejects.toMatchObject({ code: 'auth_handoff_invalid' });
  });
});

import type { ProfileData } from '@jaa/contracts';
import {
  auditEvents,
  authRefreshTokens,
  authSessions,
  candidateProfiles,
  cvAssets,
  isForeignKeyViolation,
  profileRevisions,
  users,
} from '@jaa/db';
import { SEED } from '@jaa/fixtures/seed';
import type { AppConfig } from '@jaa/platform';
import { randomToken, sha256Hex } from '@jaa/platform';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { AppContext } from '../context';
import { createTestContext, createUser, signInAs } from '../testing';
import type { TestContext } from '../testing';
import {
  authenticateAccessToken,
  completeDevLogin,
  DEV_AUTH_ISSUER,
  getMe,
  listAuthProviders,
  logout,
  redeemHandoff,
  refreshSession,
  revokeAllSessions,
  startAuth,
} from './index';
import { extensionRedirect, extensionSide } from './testing/flow';

let t: TestContext;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(async () => {
  await t.close();
});
beforeEach(() => {
  t.logger.clear();
});

function withAuth(patch: Partial<AppConfig['auth']>, env?: AppConfig['env']): AppContext {
  return {
    ...t.ctx,
    config: {
      ...t.ctx.config,
      ...(env === undefined ? {} : { env }),
      auth: { ...t.ctx.config.auth, ...patch },
    },
  };
}

function stateOf(html: string): string {
  const state = /name="state" value="([^"]+)"/.exec(html)?.[1];
  if (state === undefined) throw new Error('no transaction field in the page');
  return state;
}

async function devStart(ctx: AppContext = t.ctx) {
  const ext = extensionSide(ctx);
  const started = await startAuth(ctx, 'dev', ext.query);
  if (started.kind !== 'html') throw new Error('expected a page');
  return { ext, started, state: stateOf(started.html) };
}

async function auditOf(userId: string, type: string) {
  return t.ctx.db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.userId, userId), eq(auditEvents.type, type)));
}

describe('dev sign-in', () => {
  it('uses the issuer of the seeded demo identities', () => {
    expect(DEV_AUTH_ISSUER).toBe(SEED.issuer);
  });

  it('shows the seeded demo accounts on a script-free page and signs the chosen one in', async () => {
    const { ext, started, state } = await devStart();
    const html = started.html;
    expect(html).toContain('Asha Verma');
    expect(html).toContain('Rohan Mehta');
    expect(html).toContain('<form method="post" action="/v1/auth/dev/callback">');
    expect(html).toContain('name="subject" value="demo-candidate-1"');
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toContain('accessCode');
    // The page carries the transaction state and nothing reusable: no cookie value, no tokens.
    expect(html).not.toContain(started.bindingCookie.value);
    expect(html).not.toContain('jaa_at_');

    const { location } = await completeDevLogin(
      t.ctx,
      { tx: state, subject: 'demo-candidate-1' },
      started.bindingCookie.value,
    );
    const back = extensionRedirect(location);
    expect(back.base).toBe(ext.query.redirect_uri);
    expect(Object.keys(back.params).sort()).toEqual(['code', 'state']);
    expect(back.params['state']).toBe(ext.extState);

    const session = await redeemHandoff(
      t.ctx,
      { code: back.params['code'], codeVerifier: ext.codeVerifier },
      { origin: null },
    );
    expect(session.user).toEqual({
      id: t.seeded.users['demo-candidate-1'],
      email: 'asha.verma@example.com',
      displayName: 'Asha Verma',
    });
    const me = await getMe(t.ctx, (await authenticateAccessToken(t.ctx, session.accessToken)).userId);
    expect(me.user.id).toBe(t.seeded.users['demo-candidate-1']);
    expect(me.features.devAuth).toBe(true);
    const audit = await auditOf(session.user.id, 'auth.sign_in');
    expect(audit.at(-1)?.meta).toMatchObject({ provider: 'dev' });
    expect(t.logger.rawText()).not.toContain('example.com');
  });

  it('escapes what it prints', async () => {
    const subject = 'x"><script>alert(1)</script>';
    await createUser(t.ctx, { subject, displayName: '<img src=x onerror=alert(1)>' });
    try {
      const { started } = await devStart();
      expect(started.html).not.toMatch(/<script/i);
      expect(started.html).not.toContain('<img');
      expect(started.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    } finally {
      await t.ctx.db.delete(users).where(eq(users.subject, subject));
    }
  });

  it('only offers demo identities: an account of another issuer cannot be chosen', async () => {
    await createUser(t.ctx, { subject: 'google-person', issuer: 'https://accounts.google.com' });
    const { ext, started, state } = await devStart();
    expect(started.html).not.toContain('google-person');
    const { location } = await completeDevLogin(
      t.ctx,
      { tx: state, subject: 'google-person' },
      started.bindingCookie.value,
    );
    expect(extensionRedirect(location).params).toEqual({ error: 'forbidden', state: ext.extState });

    const second = await devStart();
    const unknown = await completeDevLogin(
      t.ctx,
      { tx: second.state, subject: 'nobody-at-all' },
      second.started.bindingCookie.value,
    );
    expect(extensionRedirect(unknown.location).params['error']).toBe('forbidden');
  });

  it('applies the transaction rules: one-time state, expiry, browser binding', async () => {
    const reused = await devStart();
    const cookie = reused.started.bindingCookie.value;
    await completeDevLogin(t.ctx, { tx: reused.state, subject: 'demo-candidate-1' }, cookie);
    await expect(
      completeDevLogin(t.ctx, { tx: reused.state, subject: 'demo-candidate-1' }, cookie),
    ).rejects.toMatchObject({ code: 'auth_state_invalid' });

    const expired = await devStart();
    t.clock.advance(t.ctx.config.auth.transactionTtlSeconds * 1000);
    await expect(
      completeDevLogin(
        t.ctx,
        { tx: expired.state, subject: 'demo-candidate-1' },
        expired.started.bindingCookie.value,
      ),
    ).rejects.toMatchObject({ code: 'auth_state_invalid' });

    const unbound = await devStart();
    await expect(
      completeDevLogin(t.ctx, { tx: unbound.state, subject: 'demo-candidate-1' }, randomToken('')),
    ).rejects.toMatchObject({ code: 'auth_state_invalid' });
    await expect(
      completeDevLogin(
        t.ctx,
        { tx: randomToken(''), subject: 'demo-candidate-1' },
        unbound.started.bindingCookie.value,
      ),
    ).rejects.toMatchObject({ code: 'auth_state_invalid' });
  });

  it('does not exist when configuration switches it off', async () => {
    const off = withAuth({ devEnabled: false });
    const { started, state } = await devStart();
    await expect(startAuth(off, 'dev', extensionSide(off).query)).rejects.toMatchObject({
      code: 'feature_disabled',
    });
    // A transaction started while it was on cannot be finished once it is off.
    await expect(
      completeDevLogin(off, { tx: state, subject: 'demo-candidate-1' }, started.bindingCookie.value),
    ).rejects.toMatchObject({ code: 'feature_disabled', httpStatus: 403 });
    expect(await listAuthProviders(off)).toEqual({ providers: [] });
    expect((await getMe(off, t.seeded.users['demo-candidate-1'] ?? '')).features.devAuth).toBe(false);
  });

  it('never exists in production, even if the flag were on', async () => {
    const production = withAuth({ devEnabled: true }, 'production');
    await expect(startAuth(production, 'dev', extensionSide(production).query)).rejects.toMatchObject({
      code: 'feature_disabled',
    });
    await expect(
      completeDevLogin(production, { tx: randomToken(''), subject: 'demo-candidate-1' }, 'cookie'),
    ).rejects.toMatchObject({ code: 'feature_disabled' });
    expect((await listAuthProviders(production)).providers).toEqual([]);
  });

  describe('with an access code (staging)', () => {
    const ACCESS_CODE = 'staging-access-7Qm2Xv9LpR4t';
    const staging = (): AppContext => withAuth({ devAccessCode: ACCESS_CODE }, 'staging');

    it('asks for the code on the page and accepts the right one', async () => {
      const { ext, started, state } = await devStart(staging());
      expect(started.html).toContain('name="accessCode"');
      expect(started.html).toContain('type="password"');
      expect(started.html).not.toContain(ACCESS_CODE);
      const { location } = await completeDevLogin(
        staging(),
        { tx: state, subject: 'demo-candidate-2', accessCode: ACCESS_CODE },
        started.bindingCookie.value,
      );
      const back = extensionRedirect(location);
      expect(back.params['code']).toBeDefined();
      const session = await redeemHandoff(
        staging(),
        { code: back.params['code'], codeVerifier: ext.codeVerifier },
        { origin: null },
      );
      expect(session.user.email).toBe('rohan.mehta@example.com');
    });

    it.each([
      ['a wrong code', 'staging-access-7Qm2Xv9LpR4u'],
      ['a prefix of the code', 'staging-access-7Qm'],
      ['an empty code', ''],
      ['no code', undefined],
    ])('refuses %s', async (_label, accessCode) => {
      const { ext, started, state } = await devStart(staging());
      const { location } = await completeDevLogin(
        staging(),
        { tx: state, subject: 'demo-candidate-2', ...(accessCode === undefined ? {} : { accessCode }) },
        started.bindingCookie.value,
      );
      expect(extensionRedirect(location).params).toEqual({ error: 'forbidden', state: ext.extState });
      // The attempt consumed the transaction: guessing needs a new sign-in every time.
      await expect(
        completeDevLogin(
          staging(),
          { tx: state, subject: 'demo-candidate-2', accessCode: ACCESS_CODE },
          started.bindingCookie.value,
        ),
      ).rejects.toMatchObject({ code: 'auth_state_invalid' });
      expect(t.logger.rawText()).not.toContain(ACCESS_CODE);
    });

    it('is closed in staging when no code is configured', async () => {
      const open = withAuth({ devAccessCode: null }, 'staging');
      await expect(startAuth(open, 'dev', extensionSide(open).query)).rejects.toMatchObject({
        code: 'feature_disabled',
      });
      await expect(
        completeDevLogin(open, { tx: randomToken(''), subject: 'demo-candidate-1' }, 'cookie'),
      ).rejects.toMatchObject({ code: 'feature_disabled' });
    });
  });
});

describe('sessions', () => {
  it('signInAs creates a real, working session', async () => {
    const signedIn = await signInAs(t.ctx, 'demo-candidate-1');
    expect(signedIn.userId).toBe(t.seeded.users['demo-candidate-1']);
    expect(await authenticateAccessToken(t.ctx, signedIn.accessToken)).toEqual({
      userId: signedIn.userId,
      sessionId: signedIn.sessionId,
    });
    // Also for a user that cannot use the dev flow.
    const other = await createUser(t.ctx, { issuer: 'https://accounts.google.com' });
    const direct = await signInAs(t.ctx, other.subject);
    expect((await authenticateAccessToken(t.ctx, direct.accessToken)).userId).toBe(other.userId);
  });

  it('stores only hashes of the tokens', async () => {
    const signedIn = await signInAs(t.ctx, 'demo-candidate-1');
    const [session] = await t.ctx.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.id, signedIn.sessionId));
    const tokens = await t.ctx.db
      .select()
      .from(authRefreshTokens)
      .where(eq(authRefreshTokens.sessionId, signedIn.sessionId));
    expect(session?.accessTokenHash).toBe(sha256Hex(signedIn.accessToken));
    expect(tokens.map((token) => token.tokenHash)).toEqual([sha256Hex(signedIn.refreshToken)]);
    const stored = JSON.stringify([session, tokens]);
    expect(stored).not.toContain(signedIn.accessToken);
    expect(stored).not.toContain(signedIn.refreshToken);
  });

  it('rejects anything that is not a live access token', async () => {
    const signedIn = await signInAs(t.ctx, 'demo-candidate-1');
    const notAccessTokens = [
      '',
      'garbage',
      randomToken('jaa_at_'),
      signedIn.refreshToken,
      `${signedIn.accessToken}x`,
    ];
    for (const token of notAccessTokens) {
      await expect(authenticateAccessToken(t.ctx, token)).rejects.toMatchObject({
        code: 'unauthenticated',
        httpStatus: 401,
      });
    }
    await expect(refreshSession(t.ctx, signedIn.accessToken)).rejects.toMatchObject({
      code: 'unauthenticated',
    });
    await expect(refreshSession(t.ctx, randomToken('jaa_rt_'))).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });

  it('expires the access token and lets the refresh token renew it', async () => {
    const signedIn = await signInAs(t.ctx, 'demo-candidate-1');
    t.clock.advance(t.ctx.config.auth.accessTokenTtlSeconds * 1000 - 1);
    await expect(authenticateAccessToken(t.ctx, signedIn.accessToken)).resolves.toBeDefined();
    t.clock.advance(1);
    await expect(authenticateAccessToken(t.ctx, signedIn.accessToken)).rejects.toMatchObject({
      code: 'session_expired',
      httpStatus: 401,
    });
    const renewed = await refreshSession(t.ctx, signedIn.refreshToken);
    expect(await authenticateAccessToken(t.ctx, renewed.accessToken)).toEqual({
      userId: signedIn.userId,
      sessionId: signedIn.sessionId,
    });
  });

  it('rotates on refresh: new pair, old access token dead, old refresh token marked used', async () => {
    const signedIn = await signInAs(t.ctx, 'demo-candidate-1');
    t.clock.advance(60_000);
    const pair = await refreshSession(t.ctx, signedIn.refreshToken);
    expect(pair.accessToken).toMatch(/^jaa_at_/);
    expect(pair.refreshToken).toMatch(/^jaa_rt_/);
    expect(pair.accessToken).not.toBe(signedIn.accessToken);
    expect(pair.refreshToken).not.toBe(signedIn.refreshToken);
    expect(Date.parse(pair.accessExpiresAt) - t.clock.now().getTime()).toBe(
      t.ctx.config.auth.accessTokenTtlSeconds * 1000,
    );
    expect(Object.keys(pair).sort()).toEqual([
      'accessExpiresAt',
      'accessToken',
      'refreshExpiresAt',
      'refreshToken',
    ]);

    await expect(authenticateAccessToken(t.ctx, signedIn.accessToken)).rejects.toMatchObject({
      code: 'unauthenticated',
    });
    await expect(authenticateAccessToken(t.ctx, pair.accessToken)).resolves.toMatchObject({
      userId: signedIn.userId,
    });

    const tokens = await t.ctx.db
      .select()
      .from(authRefreshTokens)
      .where(eq(authRefreshTokens.sessionId, signedIn.sessionId));
    const old = tokens.find((token) => token.tokenHash === sha256Hex(signedIn.refreshToken));
    const next = tokens.find((token) => token.tokenHash === sha256Hex(pair.refreshToken));
    expect(tokens).toHaveLength(2);
    expect(old?.usedAt?.toISOString()).toBe(t.clock.now().toISOString());
    expect(old?.replacedBy).toBe(next?.id);
    expect(next?.usedAt).toBeNull();
  });

  it('treats a reused refresh token as theft: the session is revoked and the event audited', async () => {
    const signedIn = await signInAs(t.ctx, 'demo-candidate-1');
    const bystander = await signInAs(t.ctx, 'demo-candidate-1');
    const pair = await refreshSession(t.ctx, signedIn.refreshToken);

    await expect(
      refreshSession(t.ctx, signedIn.refreshToken, { requestId: 'req-reuse' }),
    ).rejects.toMatchObject({ code: 'refresh_reuse_detected', httpStatus: 401 });
    // Everything that came out of that session is dead, including the newest pair.
    await expect(authenticateAccessToken(t.ctx, pair.accessToken)).rejects.toMatchObject({
      code: 'session_revoked',
    });
    await expect(refreshSession(t.ctx, pair.refreshToken)).rejects.toMatchObject({ code: 'session_revoked' });
    await expect(refreshSession(t.ctx, signedIn.refreshToken)).rejects.toMatchObject({
      code: 'session_revoked',
    });

    const [session] = await t.ctx.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.id, signedIn.sessionId));
    expect(session).toMatchObject({ revokeReason: 'refresh_reuse' });
    expect(session?.revokedAt).not.toBeNull();
    const audit = await auditOf(signedIn.userId, 'auth.refresh_reuse');
    const mine = audit.filter((event) => event.meta['sessionId'] === signedIn.sessionId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ requestId: 'req-reuse' });
    expect(t.logger.rawText()).not.toContain('jaa_rt_');

    // The user's other session is not affected.
    await expect(authenticateAccessToken(t.ctx, bystander.accessToken)).resolves.toMatchObject({
      sessionId: bystander.sessionId,
    });
  });

  it('expires an idle refresh token', async () => {
    const signedIn = await signInAs(t.ctx, 'demo-candidate-1');
    t.clock.advance(t.ctx.config.auth.refreshTokenTtlSeconds * 1000);
    await expect(refreshSession(t.ctx, signedIn.refreshToken)).rejects.toMatchObject({
      code: 'session_expired',
    });
    // Expiry is not reuse: the session is not marked revoked.
    const [session] = await t.ctx.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.id, signedIn.sessionId));
    expect(session?.revokedAt).toBeNull();
  });

  it('ends at the absolute lifetime, however often it is refreshed', async () => {
    const { refreshTokenTtlSeconds, sessionTtlSeconds } = t.ctx.config.auth;
    const signedIn = await signInAs(t.ctx, 'demo-candidate-1');
    const sessionEnd = t.clock.now().getTime() + sessionTtlSeconds * 1000;
    const step = (refreshTokenTtlSeconds - 60) * 1000;
    let refreshToken = signedIn.refreshToken;
    let refreshExpiresAt = '';
    while (t.clock.now().getTime() + step < sessionEnd) {
      t.clock.advance(step);
      const pair = await refreshSession(t.ctx, refreshToken);
      // No token ever outlives the session.
      expect(Date.parse(pair.refreshExpiresAt)).toBeLessThanOrEqual(sessionEnd);
      expect(Date.parse(pair.accessExpiresAt)).toBeLessThanOrEqual(sessionEnd);
      refreshToken = pair.refreshToken;
      refreshExpiresAt = pair.refreshExpiresAt;
    }
    expect(Date.parse(refreshExpiresAt)).toBe(sessionEnd);
    t.clock.set(sessionEnd - 1);
    const last = await refreshSession(t.ctx, refreshToken);
    expect(Date.parse(last.accessExpiresAt)).toBe(sessionEnd);
    t.clock.set(sessionEnd);
    await expect(authenticateAccessToken(t.ctx, last.accessToken)).rejects.toMatchObject({
      code: 'session_expired',
    });
    await expect(refreshSession(t.ctx, last.refreshToken)).rejects.toMatchObject({ code: 'session_expired' });
  });

  it('logout revokes that session only', async () => {
    const first = await signInAs(t.ctx, 'demo-candidate-1');
    const second = await signInAs(t.ctx, 'demo-candidate-1');
    await logout(t.ctx, first.sessionId, { requestId: 'req-logout' });

    await expect(authenticateAccessToken(t.ctx, first.accessToken)).rejects.toMatchObject({
      code: 'session_revoked',
      httpStatus: 401,
    });
    await expect(refreshSession(t.ctx, first.refreshToken)).rejects.toMatchObject({
      code: 'session_revoked',
    });
    await expect(authenticateAccessToken(t.ctx, second.accessToken)).resolves.toBeDefined();

    const [session] = await t.ctx.db.select().from(authSessions).where(eq(authSessions.id, first.sessionId));
    expect(session).toMatchObject({ revokeReason: 'logout' });
    const logoutsOfFirst = async () =>
      (await auditOf(first.userId, 'auth.logout')).filter(
        (event) => event.meta['sessionId'] === first.sessionId,
      );
    const audit = await logoutsOfFirst();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ requestId: 'req-logout' });

    // Logging out twice is harmless and is not audited twice.
    await logout(t.ctx, first.sessionId);
    expect(await logoutsOfFirst()).toHaveLength(1);
  });

  it('revoke-all ends every session of the user and nobody else’s', async () => {
    const a1 = await signInAs(t.ctx, 'demo-candidate-1');
    const a2 = await signInAs(t.ctx, 'demo-candidate-1');
    const b = await signInAs(t.ctx, 'demo-candidate-2');
    await revokeAllSessions(t.ctx, a1.userId);

    for (const session of [a1, a2]) {
      await expect(authenticateAccessToken(t.ctx, session.accessToken)).rejects.toMatchObject({
        code: 'session_revoked',
      });
      await expect(refreshSession(t.ctx, session.refreshToken)).rejects.toMatchObject({
        code: 'session_revoked',
      });
    }
    await expect(authenticateAccessToken(t.ctx, b.accessToken)).resolves.toEqual({
      userId: b.userId,
      sessionId: b.sessionId,
    });
    await expect(refreshSession(t.ctx, b.refreshToken)).resolves.toBeDefined();
    const audit = await auditOf(a1.userId, 'auth.revoke_all');
    expect(audit.at(-1)?.meta['sessions']).toBeGreaterThanOrEqual(2);
    // A new sign-in afterwards works.
    const again = await signInAs(t.ctx, 'demo-candidate-1');
    await expect(authenticateAccessToken(t.ctx, again.accessToken)).resolves.toBeDefined();
  });

  it('keeps two users apart', async () => {
    const asha = await signInAs(t.ctx, 'demo-candidate-1');
    const rohan = await signInAs(t.ctx, 'demo-candidate-2');
    expect(asha.userId).not.toBe(rohan.userId);

    const ashaAuth = await authenticateAccessToken(t.ctx, asha.accessToken);
    const rohanAuth = await authenticateAccessToken(t.ctx, rohan.accessToken);
    expect(ashaAuth.userId).toBe(asha.userId);
    expect(rohanAuth.userId).toBe(rohan.userId);
    expect((await getMe(t.ctx, ashaAuth.userId)).user.email).toBe('asha.verma@example.com');
    expect((await getMe(t.ctx, rohanAuth.userId)).user.email).toBe('rohan.mehta@example.com');

    // One user's refresh, theft detection and logout never touch the other's session.
    const ashaNext = await refreshSession(t.ctx, asha.refreshToken);
    expect((await authenticateAccessToken(t.ctx, ashaNext.accessToken)).userId).toBe(asha.userId);
    await expect(refreshSession(t.ctx, asha.refreshToken)).rejects.toMatchObject({
      code: 'refresh_reuse_detected',
    });
    await expect(authenticateAccessToken(t.ctx, rohan.accessToken)).resolves.toEqual(rohanAuth);
    await logout(t.ctx, rohan.sessionId);
    const ashaLogouts = await auditOf(asha.userId, 'auth.logout');
    expect(ashaLogouts.some((event) => event.meta['sessionId'] === rohan.sessionId)).toBe(false);
    const rohanLogouts = await auditOf(rohan.userId, 'auth.logout');
    expect(rohanLogouts.some((event) => event.meta['sessionId'] === rohan.sessionId)).toBe(true);
  });

  it('ends the sessions of an account that is being deleted', async () => {
    const person = await createUser(t.ctx);
    const signedIn = await signInAs(t.ctx, person.subject);
    await t.ctx.db.update(users).set({ status: 'deleting' }).where(eq(users.id, person.userId));
    await expect(authenticateAccessToken(t.ctx, signedIn.accessToken)).rejects.toMatchObject({
      code: 'session_revoked',
    });
    await expect(refreshSession(t.ctx, signedIn.refreshToken)).rejects.toMatchObject({
      code: 'session_revoked',
    });
    await expect(getMe(t.ctx, person.userId)).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});

describe('getMe onboarding', () => {
  type CvStatus = 'parsed' | 'needs_manual' | 'rejected' | 'quarantined';

  async function addCv(userId: string, versionNo: number, status: CvStatus): Promise<string> {
    const now = t.clock.now();
    const [row] = await t.ctx.db
      .insert(cvAssets)
      .values({
        userId,
        versionNo,
        originalFilename: 'cv.pdf',
        declaredMime: 'application/pdf',
        detectedType: 'pdf',
        sizeBytes: 1000,
        sha256: sha256Hex(`${userId}-${versionNo}`),
        storageKey: `clean/${userId}/${versionNo}.pdf`,
        status,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: cvAssets.id });
    if (row === undefined) throw new Error('cv insert returned no row');
    return row.id;
  }

  const none = {
    hasParsedCv: false,
    activeCvId: null,
    hasApprovedProfile: false,
    questionnaireComplete: false,
    complete: false,
  };

  it('tolerates a user with no rows at all and follows the rows as they appear', async () => {
    const person = await createUser(t.ctx);
    const other = await createUser(t.ctx);
    const onboarding = async (userId: string) => (await getMe(t.ctx, userId)).onboarding;
    expect(await onboarding(person.userId)).toEqual(none);

    // A CV that was not processed does not count.
    await addCv(person.userId, 1, 'quarantined');
    await addCv(person.userId, 2, 'rejected');
    expect(await onboarding(person.userId)).toEqual(none);

    const cvId = await addCv(person.userId, 3, 'parsed');
    expect(await onboarding(person.userId)).toEqual({ ...none, hasParsedCv: true });

    const now = t.clock.now();
    await t.ctx.db
      .insert(candidateProfiles)
      .values({ userId: person.userId, activeCvAssetId: cvId, createdAt: now, updatedAt: now });
    expect(await onboarding(person.userId)).toEqual({ ...none, hasParsedCv: true, activeCvId: cvId });

    await t.ctx.db.insert(profileRevisions).values({
      userId: person.userId,
      revisionNo: 1,
      status: 'draft',
      data: {} as ProfileData,
      createdAt: now,
      updatedAt: now,
    });
    expect((await onboarding(person.userId)).hasApprovedProfile).toBe(false);
    await t.ctx.db
      .update(profileRevisions)
      .set({ status: 'approved', approvedAt: now })
      .where(eq(profileRevisions.userId, person.userId));
    expect(await onboarding(person.userId)).toMatchObject({ hasApprovedProfile: true, complete: false });

    await t.ctx.db
      .update(candidateProfiles)
      .set({ questionnaireCompletedAt: now })
      .where(eq(candidateProfiles.userId, person.userId));
    expect(await onboarding(person.userId)).toEqual({
      hasParsedCv: true,
      activeCvId: cvId,
      hasApprovedProfile: true,
      questionnaireComplete: true,
      complete: true,
    });

    // Another user's rows never count for this one.
    expect(await onboarding(other.userId)).toEqual(none);

    // A deleted active CV takes the candidate out of "complete".
    await t.ctx.db.update(cvAssets).set({ deletedAt: now }).where(eq(cvAssets.id, cvId));
    expect(await onboarding(person.userId)).toMatchObject({
      hasParsedCv: false,
      activeCvId: null,
      complete: false,
    });
  });

  it('does not accept another user’s CV as the active one', async () => {
    const person = await createUser(t.ctx);
    const other = await createUser(t.ctx);
    const foreignCv = await addCv(other.userId, 1, 'parsed');
    const now = t.clock.now();
    // The database refuses the cross-user row itself (composite foreign key on (cv id, user id)).
    const refused = await t.ctx.db
      .insert(candidateProfiles)
      .values({ userId: person.userId, activeCvAssetId: foreignCv, createdAt: now, updatedAt: now })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(isForeignKeyViolation(refused, 'candidate_profiles_active_cv_asset_id_user_id_fk')).toBe(true);
    // Nothing was stored, and getMe still answers for a candidate with only a foreign CV around.
    expect((await getMe(t.ctx, person.userId)).onboarding).toEqual(none);
    expect((await getMe(t.ctx, other.userId)).onboarding).toMatchObject({
      hasParsedCv: true,
      activeCvId: null,
    });
  });

  it('refuses an unknown user', async () => {
    await expect(getMe(t.ctx, '6f1c2f0e-4c0f-4c59-9a55-0d3f5e9c7a11')).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });
});

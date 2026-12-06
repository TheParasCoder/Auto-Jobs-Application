// Sign-in end to end over HTTP (30-api section 4): the Google leg against the mock OpenID provider,
// the dev leg, the cookie that binds a browser to its attempt, the HTML error page, and the session
// lifecycle behind the bearer tokens.
import { createHash, randomBytes } from 'node:crypto';

import { createTestContext } from '@jaa/core/testing';
import type { TestContext } from '@jaa/core/testing';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/index';
import { bearer, BUILD_SHA, errorOf, EXTENSION_ORIGIN, EXTENSION_REDIRECT, withConfig } from './support';

const BINDING_COOKIE = 'jaa_auth_tx';

interface Pkce {
  verifier: string;
  challenge: string;
  state: string;
}

interface Tokens {
  accessToken: string;
  accessExpiresAt: string;
  refreshToken: string;
  refreshExpiresAt: string;
  user?: { id: string; email: string; displayName: string | null };
}

function pkce(): Pkce {
  const verifier = randomBytes(32).toString('base64url');
  return {
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    state: randomBytes(18).toString('base64url'),
  };
}

function startUrl(provider: 'google' | 'dev', attempt: Pkce, redirectUri = EXTENSION_REDIRECT): string {
  const query = new URLSearchParams({
    redirect_uri: redirectUri,
    state: attempt.state,
    code_challenge: attempt.challenge,
    code_challenge_method: 'S256',
  });
  return `/v1/auth/${provider}/start?${query.toString()}`;
}

function bindingCookie(response: LightMyRequestResponse): { value: string; raw: string } {
  const raw = [response.headers['set-cookie']].flat().find((line) => line?.startsWith(`${BINDING_COOKIE}=`));
  if (raw === undefined) throw new Error('no binding cookie was set');
  const value = /^[^=]+=([^;]*)/.exec(raw)?.[1] ?? '';
  return { value, raw };
}

function expectErrorPage(response: LightMyRequestResponse, status: number, code: string): void {
  expect(response.statusCode).toBe(status);
  expect(response.headers['content-type']).toContain('text/html');
  expect(response.headers.location).toBeUndefined();
  expect(response.body).toContain('Sign-in could not be completed');
  expect(response.body).toContain(code);
  expect(response.body).not.toMatch(/<script/i);
  const csp = String(response.headers['content-security-policy']);
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("form-action 'none'");
  expect(csp).not.toContain('unsafe-inline');
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.headers['x-content-type-options']).toBe('nosniff');
}

let t: TestContext;
let app: FastifyInstance;

beforeAll(async () => {
  t = await createTestContext({ oidc: true });
  // Sign-in makes several requests per attempt: keep the per-address limit out of the way.
  app = buildApp(withConfig(t.ctx, { rateLimits: { auth: { max: 1000, windowSeconds: 60 } } }), {
    build: BUILD_SHA,
  });
});

afterAll(async () => {
  await app.close();
  await t.close();
});

/** Walks the browser part of a Google sign-in and returns the redirect to the extension. */
async function googleSignIn(attempt: Pkce): Promise<URL> {
  const start = await app.inject({ method: 'GET', url: startUrl('google', attempt) });
  expect(start.statusCode).toBe(302);
  const cookie = bindingCookie(start);
  // The "browser" follows the redirect to the provider, which approves the demo identity.
  const provider = await fetch(String(start.headers.location), { redirect: 'manual' });
  expect(provider.status).toBe(302);
  const back = new URL(String(provider.headers.get('location')));
  const callback = await app.inject({
    method: 'GET',
    url: `${back.pathname}${back.search}`,
    cookies: { [BINDING_COOKIE]: cookie.value },
  });
  expect(callback.statusCode).toBe(302);
  return new URL(String(callback.headers.location));
}

async function redeem(code: string, verifier: string): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url: '/v1/auth/redeem',
    headers: { origin: EXTENSION_ORIGIN },
    payload: { code, codeVerifier: verifier },
  });
}

describe('providers', () => {
  it('lists what this server offers, with the start path of each', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/auth/providers' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      providers: [
        { id: 'google', displayName: 'Google', startPath: '/v1/auth/google/start' },
        { id: 'dev', displayName: 'Demo account', startPath: '/v1/auth/dev/start' },
      ],
    });
  });
});

describe('Google sign-in through the mock OpenID provider', () => {
  it('starts with a redirect to the provider and a binding cookie', async () => {
    const attempt = pkce();
    const start = await app.inject({ method: 'GET', url: startUrl('google', attempt) });
    expect(start.statusCode).toBe(302);

    const location = new URL(String(start.headers.location));
    expect(location.origin).toBe(t.servers.oidc?.issuer);
    expect(location.searchParams.get('response_type')).toBe('code');
    expect(location.searchParams.get('redirect_uri')).toBe(
      `${t.ctx.config.server.publicApiOrigin}/v1/auth/google/callback`,
    );
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    // Our own state and challenge go to the provider, not the extension's.
    expect(location.searchParams.get('state')).not.toBe(attempt.state);
    expect(location.searchParams.get('code_challenge')).not.toBe(attempt.challenge);

    const cookie = bindingCookie(start);
    expect(cookie.value.length).toBeGreaterThanOrEqual(16);
    expect(cookie.raw).toMatch(/HttpOnly/i);
    expect(cookie.raw).toMatch(/SameSite=Lax/i);
    expect(cookie.raw).toMatch(/Path=\/v1\/auth/i);
    expect(cookie.raw).toMatch(/Max-Age=\d+/i);
    expect(start.headers['cache-control']).toBe('no-store');
  });

  it('completes: callback, handoff code, redeem with PKCE, then the session works', async () => {
    const attempt = pkce();
    const handoff = await googleSignIn(attempt);

    // The redirect to the extension carries the code and the extension's own state, nothing else.
    expect(`${handoff.origin}${handoff.pathname}`).toBe(EXTENSION_REDIRECT);
    expect([...handoff.searchParams.keys()].sort()).toEqual(['code', 'state']);
    expect(handoff.searchParams.get('state')).toBe(attempt.state);
    const code = handoff.searchParams.get('code') ?? '';

    const redeemed = await redeem(code, attempt.verifier);
    expect(redeemed.statusCode).toBe(200);
    const tokens = redeemed.json<Tokens>();
    expect(tokens.accessToken).toMatch(/^jaa_at_/);
    expect(tokens.refreshToken).toMatch(/^jaa_rt_/);
    expect(tokens.user).toMatchObject({ email: 'asha.verma@example.com', displayName: 'Asha Verma' });

    const me = await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(tokens.accessToken) });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      user: { id: tokens.user?.id, email: 'asha.verma@example.com' },
      onboarding: { complete: false },
      env: 'test',
      features: { devAuth: true },
    });

    // The handoff code works exactly once.
    const again = await redeem(code, attempt.verifier);
    expect(again.statusCode).toBe(400);
    expect(errorOf(again).code).toBe('auth_handoff_invalid');

    // Nothing secret was logged along the way.
    const log = t.logger.rawText();
    expect(log).not.toContain(tokens.accessToken);
    expect(log).not.toContain(tokens.refreshToken);
    expect(log).not.toContain(code);
    expect(log).not.toContain('asha.verma');
  });

  it('refuses a redeem with the wrong PKCE verifier and burns the code', async () => {
    const attempt = pkce();
    const handoff = await googleSignIn(attempt);
    const code = handoff.searchParams.get('code') ?? '';
    const wrong = await redeem(code, pkce().verifier);
    expect(wrong.statusCode).toBe(400);
    expect(errorOf(wrong).code).toBe('auth_handoff_invalid');
    const right = await redeem(code, attempt.verifier);
    expect(right.statusCode).toBe(400);
  });

  it('shows an error page when the callback comes from a browser that did not start the attempt', async () => {
    const attempt = pkce();
    const start = await app.inject({ method: 'GET', url: startUrl('google', attempt) });
    const provider = await fetch(String(start.headers.location), { redirect: 'manual' });
    const back = new URL(String(provider.headers.get('location')));
    const url = `${back.pathname}${back.search}`;

    const noCookie = await app.inject({ method: 'GET', url });
    expectErrorPage(noCookie, 400, 'auth_state_invalid');

    const otherBrowser = await app.inject({
      method: 'GET',
      url,
      cookies: { [BINDING_COOKIE]: randomBytes(32).toString('base64url') },
    });
    expectErrorPage(otherBrowser, 400, 'auth_state_invalid');
  });

  it('shows an error page for an unknown state and never redirects', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/auth/google/callback?state=made-up-state-value-000&code=abc',
      cookies: { [BINDING_COOKIE]: randomBytes(32).toString('base64url') },
    });
    expectErrorPage(response, 400, 'auth_state_invalid');
  });

  it('shows an error page for a start request with a redirect that is not allow-listed', async () => {
    const response = await app.inject({
      method: 'GET',
      url: startUrl('google', pkce(), 'https://evil.example/auth'),
    });
    expectErrorPage(response, 400, 'redirect_not_allowed');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('shows an error page for a malformed start request', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/auth/google/start?state=short' });
    expectErrorPage(response, 400, 'validation_failed');
    const markup = await app.inject({
      method: 'GET',
      url: `/v1/auth/google/start?redirect_uri=${encodeURIComponent('"><script>alert(1)</script>')}`,
    });
    expect(markup.statusCode).toBe(400);
    expect(markup.body).not.toContain('<script>');
  });

  it('returns to the extension with auth_cancelled when the provider reports an error', async () => {
    const attempt = pkce();
    const start = await app.inject({ method: 'GET', url: startUrl('google', attempt) });
    const cookie = bindingCookie(start);
    t.servers.oidc?.control.denyNextConsent();
    const provider = await fetch(String(start.headers.location), { redirect: 'manual' });
    const back = new URL(String(provider.headers.get('location')));
    expect(back.searchParams.get('error')).toBeTruthy();

    const callback = await app.inject({
      method: 'GET',
      url: `${back.pathname}${back.search}`,
      cookies: { [BINDING_COOKIE]: cookie.value },
    });
    expect(callback.statusCode).toBe(302);
    const location = new URL(String(callback.headers.location));
    expect(`${location.origin}${location.pathname}`).toBe(EXTENSION_REDIRECT);
    expect(location.searchParams.get('error')).toBe('auth_cancelled');
    expect(location.searchParams.get('state')).toBe(attempt.state);
    expect(location.searchParams.get('code')).toBeNull();
  });
});

describe('session lifecycle', () => {
  async function signIn(): Promise<Tokens> {
    const attempt = pkce();
    const handoff = await googleSignIn(attempt);
    const redeemed = await redeem(handoff.searchParams.get('code') ?? '', attempt.verifier);
    expect(redeemed.statusCode).toBe(200);
    return redeemed.json<Tokens>();
  }

  const refresh = (refreshToken: string) =>
    app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      headers: { origin: EXTENSION_ORIGIN },
      payload: { refreshToken },
    });

  it('rotates on refresh and revokes the session when a used refresh token comes back', async () => {
    const first = await signIn();
    const rotated = await refresh(first.refreshToken);
    expect(rotated.statusCode).toBe(200);
    const second = rotated.json<Tokens>();
    expect(second.accessToken).not.toBe(first.accessToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    // The refresh response carries tokens only.
    expect(second.user).toBeUndefined();
    expect(
      (await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(second.accessToken) })).statusCode,
    ).toBe(200);

    const reuse = await refresh(first.refreshToken);
    expect(reuse.statusCode).toBe(401);
    expect(errorOf(reuse).code).toBe('refresh_reuse_detected');

    const afterReuse = await app.inject({
      method: 'GET',
      url: '/v1/me',
      headers: bearer(second.accessToken),
    });
    expect(afterReuse.statusCode).toBe(401);
    expect(errorOf(afterReuse).code).toBe('session_revoked');
  });

  it('answers session_expired once the access token has run out', async () => {
    const tokens = await signIn();
    t.clock.advance((t.ctx.config.auth.accessTokenTtlSeconds + 1) * 1000);
    const expired = await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(tokens.accessToken) });
    expect(expired.statusCode).toBe(401);
    expect(errorOf(expired).code).toBe('session_expired');
    // The refresh token still works: that is what the extension does next.
    expect((await refresh(tokens.refreshToken)).statusCode).toBe(200);
  });

  it('ends the session on logout', async () => {
    const tokens = await signIn();
    const logout = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: { ...bearer(tokens.accessToken), origin: EXTENSION_ORIGIN },
    });
    expect(logout.statusCode).toBe(204);
    expect(logout.body).toBe('');

    const after = await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(tokens.accessToken) });
    expect(after.statusCode).toBe(401);
    expect(errorOf(after).code).toBe('session_revoked');
    expect((await refresh(tokens.refreshToken)).statusCode).toBe(401);
  });

  it('ends every session of the user on revoke-all', async () => {
    const one = await signIn();
    const two = await signIn();
    const revoke = await app.inject({
      method: 'POST',
      url: '/v1/auth/revoke-all',
      headers: { ...bearer(one.accessToken), origin: EXTENSION_ORIGIN },
    });
    expect(revoke.statusCode).toBe(204);
    for (const tokens of [one, two]) {
      const after = await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(tokens.accessToken) });
      expect(after.statusCode).toBe(401);
      expect(errorOf(after).code).toBe('session_revoked');
    }
  });
});

describe('dev sign-in', () => {
  const own = (): string => t.ctx.config.server.publicApiOrigin;

  function formFields(html: string): { state: string; action: string } {
    const state = /name="state" value="([^"]+)"/.exec(html)?.[1];
    const action = /<form method="post" action="([^"]+)"/.exec(html)?.[1];
    if (state === undefined || action === undefined) throw new Error('the dev sign-in page has no form');
    return { state, action };
  }

  it('renders a script-free account chooser and binds the browser', async () => {
    const start = await app.inject({ method: 'GET', url: startUrl('dev', pkce()) });
    expect(start.statusCode).toBe(200);
    expect(start.headers['content-type']).toContain('text/html');
    expect(start.body).not.toMatch(/<script/i);
    expect(start.body).toContain('demo-candidate-1');
    expect(formFields(start.body).action).toBe('/v1/auth/dev/callback');

    const csp = String(start.headers['content-security-policy']);
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('script');
    // Chrome applies form-action to the redirect that follows the post (to the extension): a
    // restriction here could silently break sign-in, so there is none.
    expect(csp).not.toContain('form-action');
    // With `no-referrer` the browser would post with `Origin: null`.
    expect(start.headers['referrer-policy']).toBe('same-origin');
    expect(bindingCookie(start).raw).toMatch(/HttpOnly/i);
  });

  it('completes through the form post and the handoff', async () => {
    const attempt = pkce();
    const start = await app.inject({ method: 'GET', url: startUrl('dev', attempt) });
    const cookie = bindingCookie(start);
    const form = formFields(start.body);

    const post = await app.inject({
      method: 'POST',
      url: form.action,
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: own() },
      cookies: { [BINDING_COOKIE]: cookie.value },
      payload: new URLSearchParams({ state: form.state, subject: 'demo-candidate-2' }).toString(),
    });
    expect(post.statusCode).toBe(303);
    const handoff = new URL(String(post.headers.location));
    expect(`${handoff.origin}${handoff.pathname}`).toBe(EXTENSION_REDIRECT);
    expect(handoff.searchParams.get('state')).toBe(attempt.state);
    // The binding cookie is cleared with the answer.
    expect(bindingCookie(post).raw).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);

    const redeemed = await redeem(handoff.searchParams.get('code') ?? '', attempt.verifier);
    expect(redeemed.statusCode).toBe(200);
    expect(redeemed.json<Tokens>().user).toMatchObject({ email: 'rohan.mehta@example.com' });
  });

  it('shows an error page when the form is posted without the binding cookie', async () => {
    const start = await app.inject({ method: 'GET', url: startUrl('dev', pkce()) });
    const form = formFields(start.body);
    const post = await app.inject({
      method: 'POST',
      url: form.action,
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: own() },
      payload: new URLSearchParams({ state: form.state, subject: 'demo-candidate-1' }).toString(),
    });
    expectErrorPage(post, 400, 'auth_state_invalid');
  });

  it('shows an error page for a form without the expected fields', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/v1/auth/dev/callback',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: own() },
      payload: 'unexpected=1',
    });
    expectErrorPage(post, 400, 'auth_state_invalid');
  });
});

// Trust boundaries (30-api section 3): the session guard, Origin rules and rate limits.
import { AUTH_BROWSER_ROUTES, ROUTE_LIST } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import { createTestContext, signInAs } from '@jaa/core/testing';
import type { SignedIn, TestContext } from '@jaa/core/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/index';
import { FILE_BYTES, testExtraRoutes, testRoutes } from './routes';
import {
  bearer,
  BUILD_SHA,
  concretePath,
  errorOf,
  EXTENSION_ORIGIN,
  FOREIGN_ORIGIN,
  multipartFile,
  withConfig,
} from './support';

let t: TestContext;
let alice: SignedIn;
let bob: SignedIn;
const apps: FastifyInstance[] = [];

function makeApp(ctx: AppContext = t.ctx): FastifyInstance {
  const app = buildApp(ctx, { build: BUILD_SHA, extraRoutes: testExtraRoutes({ creates: 0 }) });
  apps.push(app);
  return app;
}

beforeAll(async () => {
  t = await createTestContext();
  alice = await signInAs(t.ctx, 'demo-candidate-1');
  bob = await signInAs(t.ctx, 'demo-candidate-2');
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

afterAll(async () => {
  await t.close();
});

describe('session guard', () => {
  const sessionRoutes = ROUTE_LIST.filter((route) => route.auth === 'session');

  it('covers the routes of the contract table', () => {
    expect(sessionRoutes.length).toBeGreaterThan(40);
  });

  it('answers 401 unauthenticated on every session route without a token', async () => {
    // Enough budget for one failed request per route from the same address.
    const app = makeApp(withConfig(t.ctx, { rateLimits: { general: { max: 1000, windowSeconds: 60 } } }));
    for (const route of sessionRoutes) {
      const response = await app.inject({ method: route.method, url: concretePath(route) });
      expect(response.statusCode, route.id).toBe(401);
      const error = errorOf(response);
      expect(error.code, route.id).toBe('unauthenticated');
      expect(error.requestId, route.id).toBe(response.headers['x-request-id']);
    }
  });

  it('answers 401 for a malformed, an unknown and a non-bearer credential', async () => {
    const app = makeApp();
    const attempts = [
      { authorization: 'Bearer short' },
      { authorization: `Bearer jaa_at_${'x'.repeat(43)}` },
      { authorization: `Basic ${Buffer.from('user:pass').toString('base64')}` },
      { authorization: alice.accessToken },
      { cookie: `access_token=${alice.accessToken}` },
    ];
    for (const headers of attempts) {
      const response = await app.inject({ method: 'GET', url: testRoutes.whoami.path, headers });
      expect(response.statusCode).toBe(401);
      expect(errorOf(response).code).toBe('unauthenticated');
    }
  });

  it('does not accept a refresh token as an access token', async () => {
    const app = makeApp();
    const response = await app.inject({
      method: 'GET',
      url: testRoutes.whoami.path,
      headers: bearer(alice.refreshToken),
    });
    expect(response.statusCode).toBe(401);
  });

  it('hands the handler the user and session of the token, and nothing from the request', async () => {
    const app = makeApp();
    const response = await app.inject({
      method: 'GET',
      url: `${testRoutes.whoami.path}?userId=${bob.userId}`,
      headers: { ...bearer(alice.accessToken), 'x-user-id': bob.userId },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ userId: alice.userId, sessionId: alice.sessionId });
  });

  it('leaves routes without auth open', async () => {
    const app = makeApp();
    const response = await app.inject({ method: 'GET', url: '/v1/auth/providers' });
    expect(response.statusCode).toBe(200);
  });
});

describe('origin rules', () => {
  const refresh = { method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: 'x' } } as const;
  const formHeaders = { 'content-type': 'application/x-www-form-urlencoded' };
  const formPayload = 'state=unknown-transaction&subject=demo-candidate-1';

  it('rejects a present Origin that is not an extension build, on any method', async () => {
    const app = makeApp();
    for (const request of [
      { method: 'GET', url: '/v1/meta' },
      { method: 'GET', url: '/healthz' },
      refresh,
    ] as const) {
      const response = await app.inject({ ...request, headers: { origin: FOREIGN_ORIGIN } });
      expect(response.statusCode).toBe(403);
      expect(errorOf(response).code).toBe('origin_not_allowed');
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    }
    const nullOrigin = await app.inject({ ...refresh, headers: { origin: 'null' } });
    expect(errorOf(nullOrigin).code).toBe('origin_not_allowed');
  });

  it('accepts the extension origin and answers with CORS headers, without credentials mode', async () => {
    const app = makeApp();
    const response = await app.inject({
      method: 'GET',
      url: '/v1/meta',
      headers: { origin: EXTENSION_ORIGIN },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe(EXTENSION_ORIGIN);
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('keeps the CORS header on errors raised by the guards, so the extension can read them', async () => {
    const app = makeApp();
    const response = await app.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { origin: EXTENSION_ORIGIN },
    });
    expect(response.statusCode).toBe(401);
    expect(response.headers['access-control-allow-origin']).toBe(EXTENSION_ORIGIN);
  });

  it('answers the preflight of the extension and gives a foreign origin nothing', async () => {
    const app = makeApp();
    const preflight = {
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization,content-type,idempotency-key',
    };
    const allowed = await app.inject({
      method: 'OPTIONS',
      url: '/v1/searches',
      headers: { origin: EXTENSION_ORIGIN, ...preflight },
    });
    expect(allowed.statusCode).toBe(204);
    expect(allowed.headers['access-control-allow-origin']).toBe(EXTENSION_ORIGIN);
    expect(String(allowed.headers['access-control-allow-headers']).toLowerCase()).toContain(
      'idempotency-key',
    );
    expect(String(allowed.headers['access-control-allow-methods'])).toContain('DELETE');

    const foreign = await app.inject({
      method: 'OPTIONS',
      url: '/v1/searches',
      headers: { origin: FOREIGN_ORIGIN, ...preflight },
    });
    // No allow-origin header: the browser refuses to send the real request.
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows a write without Origin in the test configuration', async () => {
    const app = makeApp();
    const response = await app.inject(refresh);
    expect(response.statusCode).not.toBe(403);
    expect(errorOf(response).code).not.toBe('origin_not_allowed');
  });

  it('requires an allowed Origin on every write in a staging configuration', async () => {
    const staging = withConfig(t.ctx, { env: 'staging', security: { requireOriginOnWrites: true } });
    const app = makeApp(staging);

    const missing = await app.inject(refresh);
    expect(missing.statusCode).toBe(403);
    expect(errorOf(missing).code).toBe('origin_not_allowed');

    const logout = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: bearer(bob.accessToken),
    });
    expect(logout.statusCode).toBe(403);
    // The request never reached the service: the session still works.
    const stillSignedIn = await app.inject({
      method: 'GET',
      url: testRoutes.whoami.path,
      headers: bearer(bob.accessToken),
    });
    expect(stillSignedIn.statusCode).toBe(200);

    const allowed = await app.inject({ ...refresh, headers: { origin: EXTENSION_ORIGIN } });
    expect(allowed.statusCode).not.toBe(403);

    // Reads need no Origin (a browser sends none on a plain navigation).
    expect((await app.inject({ method: 'GET', url: '/v1/meta' })).statusCode).toBe(200);
  });

  it("accepts the API's own origin only for the sign-in form post", async () => {
    const strict = withConfig(t.ctx, { security: { requireOriginOnWrites: true } });
    const app = makeApp(strict);
    const own = strict.config.server.publicApiOrigin;
    const url = AUTH_BROWSER_ROUTES.authDevCallback.path;

    const form = await app.inject({
      method: 'POST',
      url,
      headers: { ...formHeaders, origin: own },
      payload: formPayload,
    });
    // Past the Origin rule: the unknown transaction is what fails, as an HTML page.
    expect(form.statusCode).toBe(400);
    expect(form.headers['content-type']).toContain('text/html');
    expect(form.body).toContain('auth_state_invalid');

    const withoutOrigin = await app.inject({
      method: 'POST',
      url,
      headers: formHeaders,
      payload: formPayload,
    });
    expect(withoutOrigin.statusCode).toBe(403);
    expect(withoutOrigin.body).toContain('origin_not_allowed');

    const foreign = await app.inject({
      method: 'POST',
      url,
      headers: { ...formHeaders, origin: FOREIGN_ORIGIN },
      payload: formPayload,
    });
    expect(foreign.statusCode).toBe(403);

    const elsewhere = await app.inject({ ...refresh, headers: { origin: own } });
    expect(elsewhere.statusCode).toBe(403);
    expect(errorOf(elsewhere).code).toBe('origin_not_allowed');
  });
});

describe('rate limits', () => {
  // Each test builds its own app, and with it its own counters.

  it('answers 429 rate_limited past the general limit and recovers when the window ends', async () => {
    const app = makeApp(withConfig(t.ctx, { rateLimits: { general: { max: 5, windowSeconds: 60 } } }));
    for (let i = 0; i < 5; i += 1) {
      expect((await app.inject({ method: 'GET', url: '/v1/meta' })).statusCode).toBe(200);
    }
    const limited = await app.inject({ method: 'GET', url: '/v1/meta' });
    expect(limited.statusCode).toBe(429);
    expect(errorOf(limited).code).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(60);

    // Another address has its own budget (the proxy on loopback is trusted for X-Forwarded-For).
    const other = await app.inject({
      method: 'GET',
      url: '/v1/meta',
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    expect(other.statusCode).toBe(200);

    t.clock.advance(61_000);
    expect((await app.inject({ method: 'GET', url: '/v1/meta' })).statusCode).toBe(200);
  });

  it('counts signed-in requests per session, not per address', async () => {
    const app = makeApp(withConfig(t.ctx, { rateLimits: { general: { max: 3, windowSeconds: 60 } } }));
    const whoami = { method: 'GET', url: testRoutes.whoami.path } as const;
    for (let i = 0; i < 3; i += 1) {
      expect((await app.inject({ ...whoami, headers: bearer(alice.accessToken) })).statusCode).toBe(200);
    }
    const limited = await app.inject({ ...whoami, headers: bearer(alice.accessToken) });
    expect(limited.statusCode).toBe(429);
    expect((await app.inject({ ...whoami, headers: bearer(bob.accessToken) })).statusCode).toBe(200);
  });

  it('stops looking tokens up once an address has spent its budget on failures', async () => {
    const app = makeApp(withConfig(t.ctx, { rateLimits: { general: { max: 3, windowSeconds: 60 } } }));
    const guess = (n: number) => ({
      method: 'GET' as const,
      url: testRoutes.whoami.path,
      headers: {
        authorization: `Bearer jaa_at_${String(n).padStart(43, 'a')}`,
        'x-forwarded-for': '198.51.100.20',
      },
    });
    for (let i = 0; i < 3; i += 1) expect((await app.inject(guess(i))).statusCode).toBe(401);
    const blocked = await app.inject(guess(99));
    expect(blocked.statusCode).toBe(429);
    expect(errorOf(blocked).code).toBe('rate_limited');
  });

  it('applies the stricter limit to sign-in endpoints, per address', async () => {
    const app = makeApp(withConfig(t.ctx, { rateLimits: { auth: { max: 2, windowSeconds: 60 } } }));
    const refresh = {
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: `jaa_rt_${'b'.repeat(43)}` },
    } as const;
    expect((await app.inject(refresh)).statusCode).toBe(401);
    expect((await app.inject(refresh)).statusCode).toBe(401);
    const limited = await app.inject(refresh);
    expect(limited.statusCode).toBe(429);
    expect(errorOf(limited).code).toBe('rate_limited');

    // The sign-in pages share that budget and answer as pages.
    const page = await app.inject({ method: 'GET', url: '/v1/auth/google/start' });
    expect(page.statusCode).toBe(429);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.body).toContain('rate_limited');

    // Ordinary endpoints are not affected.
    expect((await app.inject({ method: 'GET', url: '/v1/meta' })).statusCode).toBe(200);
  });

  it('limits uploads per user', async () => {
    const app = makeApp(withConfig(t.ctx, { rateLimits: { uploads: { max: 1, windowSeconds: 3600 } } }));
    // The extra limit is attached by route id, so this uses the real upload route.
    const file = multipartFile('file', 'cv.pdf', FILE_BYTES);
    const upload = (token: string) => ({
      method: 'POST' as const,
      url: '/v1/resumes',
      payload: file.payload,
      headers: { ...file.headers, ...bearer(token) },
    });
    expect((await app.inject(upload(alice.accessToken))).statusCode).not.toBe(429);
    const second = await app.inject(upload(alice.accessToken));
    expect(second.statusCode).toBe(429);
    expect(errorOf(second).code).toBe('rate_limited');
    expect((await app.inject(upload(bob.accessToken))).statusCode).not.toBe(429);
  });
});

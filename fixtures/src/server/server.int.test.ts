import { createHash, randomBytes } from 'node:crypto';

import { createRemoteJWKSet, jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SAMPLE_EMPLOYER_DEV_API_KEY } from '../sample-employer';

import {
  FIXTURES_DEFAULT_PORT,
  FIXTURES_MOUNTS,
  FIXTURES_OIDC_DEV_CLIENT,
  startFixturesServer,
} from './index';
import type { FixturesServer } from './index';

let server: FixturesServer;

beforeAll(async () => {
  server = await startFixturesServer({ port: 0, version: 'test-sha' });
});
afterAll(async () => {
  await server.close();
});

async function json(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(url, init);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('standalone fixtures server', () => {
  it('documents its layout', () => {
    expect(FIXTURES_DEFAULT_PORT).toBe(8790);
    expect(FIXTURES_MOUNTS).toEqual({
      sampleEmployer: '/sample-employer',
      feeds: '/feeds',
      oidc: '/oidc',
      health: '/healthz',
    });
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
  });

  it('answers the health check', async () => {
    expect(await json(`${server.url}/healthz`)).toEqual({
      status: 200,
      body: { status: 'ok', version: 'test-sha' },
    });
    const head = await fetch(`${server.url}/healthz`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect((await json(`${server.url}/healthz`, { method: 'POST' })).status).toBe(405);
  });

  it('mounts the sample employer under /sample-employer', async () => {
    const base = `${server.url}/sample-employer`;
    const listing = await json(`${base}/api/v1/tenants/acme-demo/jobs`);
    expect(listing.status).toBe(200);
    const jobs = listing.body['jobs'] as Record<string, unknown>[];
    expect(jobs).toHaveLength(10);
    expect(jobs[1]).toMatchObject({
      id: 'se-1002',
      jobUrl: `${base}/careers/acme-demo/jobs/se-1002`,
      applyUrl: `${base}/careers/acme-demo/jobs/se-1002/apply`,
    });

    const auth = { authorization: `Bearer ${SAMPLE_EMPLOYER_DEV_API_KEY}` };
    expect((await json(`${base}/api/v1/tenants/acme-demo/jobs/se-1002/form`)).status).toBe(401);
    expect((await json(`${base}/api/v1/tenants/acme-demo/jobs/se-1002/form`, { headers: auth })).status).toBe(
      200,
    );
    expect(server.control.sampleEmployer.stats()).toMatchObject({ listings: 1, formReads: 1 });

    const page = await fetch(`${base}/careers/acme-demo/jobs/se-1002/apply`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`action="${base}/careers/acme-demo/jobs/se-1002/apply"`);

    // Not at the root, and no control endpoint.
    expect((await json(`${server.url}/api/v1/tenants/acme-demo/jobs`)).status).toBe(404);
    expect(
      (await json(`${base}/__control`, { method: 'POST', headers: auth, body: '{"action":"stats"}' })).status,
    ).toBe(404);
    expect((await json(`${server.url}/sample-employerx/api/v1/tenants/acme-demo/jobs`)).status).toBe(404);
  });

  it('mounts the provider feeds under /feeds', async () => {
    const greenhouse = await json(`${server.url}/feeds/greenhouse/v1/boards/acmenetworks/jobs`);
    expect(greenhouse.status).toBe(200);
    expect(Array.isArray(greenhouse.body['jobs'])).toBe(true);
    const lever = await fetch(`${server.url}/feeds/lever/v0/postings/globexsystems`);
    expect(lever.status).toBe(200);
    expect(Array.isArray(await lever.json())).toBe(true);
    expect((await json(`${server.url}/feeds/ashby/posting-api/job-board/initech`)).status).toBe(200);
    expect((await fetch(`${server.url}/feeds/lever/v0/postings/umbrella-offline`)).status).toBe(503);
    expect(server.control.feeds.requestLog().map((entry) => entry.path)).toContain(
      '/feeds/greenhouse/v1/boards/acmenetworks/jobs',
    );
  });

  it('mounts the mock OpenID provider under /oidc and signs in through it', async () => {
    const issuer = `${server.url}/oidc`;
    const discovery = await json(`${issuer}/.well-known/openid-configuration`);
    expect(discovery.body).toMatchObject({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
    });

    const verifier = randomBytes(32).toString('base64url');
    const nonce = randomBytes(16).toString('base64url');
    const [redirectUri] = FIXTURES_OIDC_DEV_CLIENT.redirectUris;
    const params = new URLSearchParams({
      client_id: FIXTURES_OIDC_DEV_CLIENT.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state: 'state-0123456789abcdef',
      nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    const authorize = await fetch(`${issuer}/authorize?${params.toString()}`, { redirect: 'manual' });
    expect(authorize.status).toBe(302);
    const back = new URL(authorize.headers.get('location') ?? '').searchParams;
    expect(back.get('iss')).toBe(issuer);

    const token = await json(`${issuer}/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: back.get('code') ?? '',
        redirect_uri: redirectUri,
        client_id: FIXTURES_OIDC_DEV_CLIENT.clientId,
        client_secret: FIXTURES_OIDC_DEV_CLIENT.clientSecret,
        code_verifier: verifier,
      }),
    });
    expect(token.status).toBe(200);
    const { payload } = await jwtVerify(
      token.body['id_token'] as string,
      createRemoteJWKSet(new URL(`${issuer}/jwks`)),
      {
        issuer,
        audience: FIXTURES_OIDC_DEV_CLIENT.clientId,
      },
    );
    expect(payload).toMatchObject({ email: 'asha.verma@example.com', nonce });
    expect(server.control.oidc?.stats()).toMatchObject({ discovery: 1, authorize: 1, token: 1, idTokens: 1 });
  });

  it('answers 404 for everything else', async () => {
    expect(await json(`${server.url}/`)).toEqual({ status: 404, body: { error: 'not_found' } });
    expect((await json(`${server.url}/healthz/extra`)).status).toBe(404);
    expect((await json(`${server.url}/oidc/userinfo`)).status).toBe(404);
  });
});

describe('options', () => {
  it('uses the public base URL, the given key and the control switch, and can leave the OpenID provider out', async () => {
    const custom = await startFixturesServer({
      port: 0,
      publicBaseUrl: 'https://staging.example/fixtures/',
      sampleEmployerApiKey: 'a-generated-key-of-enough-length',
      enableControl: true,
      oidc: false,
    });
    try {
      const base = `${custom.url}/sample-employer`;
      const listing = await json(`${base}/api/v1/tenants/acme-demo/jobs`);
      expect((listing.body['jobs'] as Record<string, unknown>[])[0]).toMatchObject({
        jobUrl: 'https://staging.example/fixtures/sample-employer/careers/acme-demo/jobs/se-1001',
      });

      const formUrl = `${base}/api/v1/tenants/acme-demo/jobs/se-1002/form`;
      expect(
        (await json(formUrl, { headers: { authorization: `Bearer ${SAMPLE_EMPLOYER_DEV_API_KEY}` } })).status,
      ).toBe(401);
      const auth = { authorization: 'Bearer a-generated-key-of-enough-length' };
      expect((await json(formUrl, { headers: auth })).status).toBe(200);

      const control = await json(`${base}/__control`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ action: 'closeJob', jobId: 'se-1002' }),
      });
      expect(control).toMatchObject({ status: 200, body: { ok: true } });
      expect((await json(formUrl, { headers: auth })).status).toBe(410);

      expect(custom.control.oidc).toBeNull();
      expect((await json(`${custom.url}/oidc/.well-known/openid-configuration`)).status).toBe(404);
    } finally {
      await custom.close();
    }
  });

  it('puts the public base URL into the issuer of the OpenID provider', async () => {
    const custom = await startFixturesServer({
      port: 0,
      publicBaseUrl: 'https://staging.example/fixtures',
      oidc: {
        clientId: 'c',
        clientSecret: 's',
        redirectUris: ['https://staging.example/v1/auth/google/callback'],
      },
    });
    try {
      const discovery = await json(`${custom.url}/oidc/.well-known/openid-configuration`);
      expect(discovery.body).toMatchObject({
        issuer: 'https://staging.example/fixtures/oidc',
        token_endpoint: 'https://staging.example/fixtures/oidc/token',
      });
    } finally {
      await custom.close();
    }
  });
});

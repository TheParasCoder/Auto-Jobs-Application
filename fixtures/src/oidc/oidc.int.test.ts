import { createHash, randomBytes } from 'node:crypto';

import { createRemoteJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { MOCK_OIDC_BAD_TOKEN_MODES, MOCK_OIDC_DEFAULT_USERS, startMockOidc } from './index';
import type { MockOidc, MockOidcBadTokenMode } from './index';

const CLIENT_ID = 'test-client.apps.example.invalid';
const CLIENT_SECRET = 'test-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:8787/v1/auth/google/callback';

let clock = new Date('2026-12-01T09:30:00.000Z');
let provider: MockOidc;

beforeAll(async () => {
  provider = await startMockOidc({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUris: [REDIRECT_URI],
    now: () => clock,
  });
});
afterAll(async () => {
  await provider.close();
});
afterEach(() => {
  provider.control.reset();
  clock = new Date('2026-12-01T09:30:00.000Z');
});

interface Transaction {
  state: string;
  nonce: string;
  verifier: string;
  challenge: string;
}

function transaction(): Transaction {
  const verifier = randomBytes(32).toString('base64url');
  return {
    state: randomBytes(16).toString('base64url'),
    nonce: randomBytes(16).toString('base64url'),
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
}

function authorizeUrl(tx: Transaction, overrides: Record<string, string | null> = {}): string {
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    state: tx.state,
    nonce: tx.nonce,
    code_challenge: tx.challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  for (const [name, value] of Object.entries(overrides)) {
    if (value === null) params.delete(name);
    else params.set(name, value);
  }
  return `${provider.issuer}/authorize?${params.toString()}`;
}

/** Follows the authorization request up to the redirect back to the client and returns its query. */
async function authorize(
  tx: Transaction,
  overrides: Record<string, string | null> = {},
): Promise<URLSearchParams> {
  const response = await fetch(authorizeUrl(tx, overrides), { redirect: 'manual' });
  await response.body?.cancel();
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get('location') ?? '');
  expect(`${location.origin}${location.pathname}`).toBe(REDIRECT_URI);
  return location.searchParams;
}

interface TokenReply {
  status: number;
  body: Record<string, unknown>;
}

async function exchange(
  code: string,
  tx: Transaction,
  overrides: Record<string, string | null> = {},
): Promise<TokenReply> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    code_verifier: tx.verifier,
  });
  for (const [name, value] of Object.entries(overrides)) {
    if (value === null) form.delete(name);
    else form.set(name, value);
  }
  const response = await fetch(`${provider.issuer}/token`, { method: 'POST', body: form });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** The whole code flow; returns the ID token of the token response. */
async function signIn(
  tx: Transaction = transaction(),
): Promise<{ idToken: string; tx: Transaction; body: Record<string, unknown> }> {
  const back = await authorize(tx);
  const reply = await exchange(back.get('code') ?? '', tx);
  expect(reply.status).toBe(200);
  return { idToken: reply.body['id_token'] as string, tx, body: reply.body };
}

/** What a relying party does: fetch the JWKS and verify signature, issuer, audience and expiry. */
async function verify(idToken: string): Promise<JWTPayload> {
  const jwks = createRemoteJWKSet(new URL(`${provider.issuer}/jwks`));
  const { payload } = await jwtVerify(idToken, jwks, {
    issuer: provider.issuer,
    audience: CLIENT_ID,
    algorithms: ['RS256'],
    currentDate: clock,
  });
  return payload;
}

describe('discovery and keys', () => {
  it('publishes the provider metadata', async () => {
    const response = await fetch(`${provider.issuer}/.well-known/openid-configuration`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      issuer: provider.issuer,
      authorization_endpoint: `${provider.issuer}/authorize`,
      token_endpoint: `${provider.issuer}/token`,
      jwks_uri: `${provider.issuer}/jwks`,
      response_types_supported: ['code'],
      id_token_signing_alg_values_supported: ['RS256'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      authorization_response_iss_parameter_supported: true,
    });
    expect(provider.url).toBe(provider.issuer);
    expect(provider.issuer).toBe(`http://127.0.0.1:${provider.port}`);
  });

  it('publishes public RSA keys only', async () => {
    const { keys } = (await (await fetch(`${provider.issuer}/jwks`)).json()) as {
      keys: Record<string, unknown>[];
    };
    expect(keys.length).toBeGreaterThanOrEqual(1);
    for (const key of keys) {
      expect(key).toMatchObject({ kty: 'RSA', alg: 'RS256', use: 'sig' });
      expect(Object.keys(key).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use']);
    }
  });

  it('answers 404 and 405 where it should', async () => {
    expect((await fetch(`${provider.issuer}/userinfo`)).status).toBe(404);
    expect((await fetch(`${provider.issuer}/token`)).status).toBe(405);
    expect((await fetch(`${provider.issuer}/jwks`, { method: 'POST' })).status).toBe(405);
  });
});

describe('authorization code flow with PKCE', () => {
  it('signs the default identity in, end to end', async () => {
    const tx = transaction();
    const back = await authorize(tx);
    expect(back.get('state')).toBe(tx.state);
    expect(back.get('iss')).toBe(provider.issuer);
    expect(back.get('error')).toBeNull();

    const reply = await exchange(back.get('code') ?? '', tx);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'openid email profile',
    });

    const idToken = reply.body['id_token'] as string;
    expect(decodeProtectedHeader(idToken)).toMatchObject({
      alg: 'RS256',
      typ: 'JWT',
      kid: expect.any(String) as string,
    });
    const claims = await verify(idToken);
    const issuedAt = Math.floor(clock.getTime() / 1000);
    expect(claims).toMatchObject({
      iss: provider.issuer,
      aud: CLIENT_ID,
      azp: CLIENT_ID,
      sub: '110000000000000000001',
      email: 'asha.verma@example.com',
      email_verified: true,
      name: 'Asha Verma',
      nonce: tx.nonce,
      iat: issuedAt,
      exp: issuedAt + 3600,
    });
    const accessToken = reply.body['access_token'] as string;
    expect(claims['at_hash']).toBe(
      createHash('sha256').update(accessToken).digest().subarray(0, 16).toString('base64url'),
    );
    expect(provider.control.lastIdToken()).toBe(idToken);
    expect(provider.control.stats()).toMatchObject({ authorize: 1, token: 1, idTokens: 1 });
  });

  it('accepts client_secret_basic', async () => {
    const tx = transaction();
    const back = await authorize(tx);
    const response = await fetch(`${provider.issuer}/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${encodeURIComponent(CLIENT_ID)}:${encodeURIComponent(CLIENT_SECRET)}`).toString('base64')}`,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: back.get('code') ?? '',
        redirect_uri: REDIRECT_URI,
        code_verifier: tx.verifier,
      }),
    });
    expect(response.status).toBe(200);
    const { id_token: idToken } = (await response.json()) as { id_token: string };
    expect((await verify(idToken)).sub).toBe('110000000000000000001');
  });

  it('refuses a wrong client secret, a wrong verifier, a reused code and another redirect URI', async () => {
    const tx = transaction();
    const code = (): Promise<string> => authorize(tx).then((back) => back.get('code') ?? '');

    expect(await exchange(await code(), tx, { client_secret: 'wrong' })).toMatchObject({
      status: 401,
      body: { error: 'invalid_client' },
    });
    expect(await exchange(await code(), tx, { client_id: 'someone-else' })).toMatchObject({ status: 401 });
    expect(await exchange(await code(), tx, { code_verifier: transaction().verifier })).toMatchObject({
      status: 400,
      body: { error: 'invalid_grant', error_description: 'Invalid code verifier.' },
    });
    expect(await exchange(await code(), tx, { code_verifier: null })).toMatchObject({
      status: 400,
      body: { error: 'invalid_grant' },
    });
    expect(await exchange(await code(), tx, { redirect_uri: 'http://127.0.0.1:1/other' })).toMatchObject({
      status: 400,
      body: { error: 'invalid_grant' },
    });
    expect(await exchange(await code(), tx, { grant_type: 'refresh_token' })).toMatchObject({
      status: 400,
      body: { error: 'unsupported_grant_type' },
    });
    expect(await exchange('made-up-code', tx)).toMatchObject({
      status: 400,
      body: { error: 'invalid_grant' },
    });

    const once = await code();
    expect((await exchange(once, tx)).status).toBe(200);
    expect(await exchange(once, tx)).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    // A code is spent by a failed attempt as well.
    const spent = await code();
    expect((await exchange(spent, tx, { code_verifier: transaction().verifier })).status).toBe(400);
    expect((await exchange(spent, tx)).status).toBe(400);
  });

  it('lets a code expire after a minute', async () => {
    const tx = transaction();
    const back = await authorize(tx);
    clock = new Date(clock.getTime() + 61_000);
    expect(await exchange(back.get('code') ?? '', tx)).toMatchObject({
      status: 400,
      body: { error: 'invalid_grant' },
    });
  });

  it('never redirects to an unregistered redirect URI or for an unknown client', async () => {
    const tx = transaction();
    const requests: Record<string, string | null>[] = [
      { redirect_uri: 'https://attacker.example.invalid/cb' },
      { client_id: 'unknown' },
      { redirect_uri: null },
    ];
    for (const overrides of requests) {
      const response = await fetch(authorizeUrl(tx, overrides), { redirect: 'manual' });
      expect(response.status).toBe(400);
      expect(response.headers.get('location')).toBeNull();
      expect(await response.text()).not.toContain('attacker');
    }
  });

  it('reports a bad request to the client: no PKCE, wrong response type, no openid scope, denied consent', async () => {
    const tx = transaction();
    expect((await authorize(tx, { code_challenge: null })).get('error')).toBe('invalid_request');
    expect((await authorize(tx, { code_challenge_method: 'plain' })).get('error')).toBe('invalid_request');
    expect((await authorize(tx, { response_type: 'token' })).get('error')).toBe('unsupported_response_type');
    expect((await authorize(tx, { scope: 'email profile' })).get('error')).toBe('invalid_scope');

    provider.control.denyNextConsent();
    const denied = await authorize(tx);
    expect(denied.get('error')).toBe('access_denied');
    expect(denied.get('state')).toBe(tx.state);
    expect(denied.get('code')).toBeNull();
    expect((await authorize(tx)).get('code')).not.toBeNull();
  });
});

describe('identities', () => {
  it('knows the two invented people', () => {
    expect(MOCK_OIDC_DEFAULT_USERS.map((user) => user.email)).toEqual([
      'asha.verma@example.com',
      'rohan.mehta@example.com',
    ]);
  });

  it('approves the selected identity or the one named by login_hint', async () => {
    provider.control.selectUser('110000000000000000002');
    expect(decodeJwt((await signIn()).idToken)).toMatchObject({
      sub: '110000000000000000002',
      email: 'rohan.mehta@example.com',
    });

    const tx = transaction();
    const back = await authorize(tx, { login_hint: 'asha.verma@example.com' });
    const reply = await exchange(back.get('code') ?? '', tx);
    expect(decodeJwt(reply.body['id_token'] as string).email).toBe('asha.verma@example.com');
    expect(() => provider.control.selectUser('nobody')).toThrow(RangeError);
  });

  it('shows an account list when no identity is selected, and each entry signs that account in', async () => {
    provider.control.selectUser(null);
    const tx = transaction();
    const response = await fetch(authorizeUrl(tx), { redirect: 'manual' });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>Choose an account</h1>');
    expect(html).toContain('Asha Verma (asha.verma@example.com)');
    expect(html.toLowerCase()).not.toContain('<script');

    const links = [...html.matchAll(/<a href="([^"]+)">/g)].map((match) =>
      (match[1] ?? '').replaceAll('&amp;', '&'),
    );
    expect(links).toHaveLength(2);
    const chosen = await fetch(links[1] ?? '', { redirect: 'manual' });
    expect(chosen.status).toBe(302);
    const back = new URL(chosen.headers.get('location') ?? '').searchParams;
    expect(back.get('state')).toBe(tx.state);
    const reply = await exchange(back.get('code') ?? '', tx);
    expect(decodeJwt(reply.body['id_token'] as string)).toMatchObject({
      email: 'rohan.mehta@example.com',
      nonce: tx.nonce,
    });
  });

  it('serves custom users, including one whose email is not verified', async () => {
    const custom = await startMockOidc({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      redirectUris: [REDIRECT_URI],
      users: [{ sub: 'u-1', email: 'new.person@example.com', name: 'New Person', emailVerified: false }],
    });
    try {
      const tx = transaction();
      const params = new URLSearchParams({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        scope: 'openid',
        code_challenge: tx.challenge,
        code_challenge_method: 'S256',
      });
      const response = await fetch(`${custom.issuer}/authorize?${params.toString()}`, { redirect: 'manual' });
      const code = new URL(response.headers.get('location') ?? '').searchParams.get('code') ?? '';
      const token = await fetch(`${custom.issuer}/token`, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT_URI,
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
          code_verifier: tx.verifier,
        }),
      });
      const claims = decodeJwt(((await token.json()) as { id_token: string }).id_token);
      expect(claims).toMatchObject({ iss: custom.issuer, sub: 'u-1', email_verified: false });
      expect(claims).not.toHaveProperty('nonce');
    } finally {
      await custom.close();
    }
  });
});

describe('bad tokens', () => {
  it('knows the seven modes of the specification', () => {
    expect([...MOCK_OIDC_BAD_TOKEN_MODES]).toEqual([
      'wrong_audience',
      'wrong_issuer',
      'expired',
      'wrong_nonce',
      'email_unverified',
      'bad_signature',
      'rotated_key',
    ]);
    // @ts-expect-error -- an unknown mode is a programming error
    expect(() => provider.control.failNextIdToken('upside_down')).toThrow(TypeError);
  });

  async function badToken(mode: MockOidcBadTokenMode): Promise<{ idToken: string; tx: Transaction }> {
    provider.control.failNextIdToken(mode);
    const { idToken, tx } = await signIn();
    // One shot: the token after it is a good one again.
    await expect(verify((await signIn()).idToken)).resolves.toMatchObject({ email_verified: true });
    return { idToken, tx };
  }

  it('wrong_audience fails the audience check', async () => {
    const { idToken } = await badToken('wrong_audience');
    await expect(verify(idToken)).rejects.toMatchObject({
      code: 'ERR_JWT_CLAIM_VALIDATION_FAILED',
      claim: 'aud',
    });
  });

  it('wrong_issuer fails the issuer check', async () => {
    const { idToken } = await badToken('wrong_issuer');
    await expect(verify(idToken)).rejects.toMatchObject({
      code: 'ERR_JWT_CLAIM_VALIDATION_FAILED',
      claim: 'iss',
    });
  });

  it('expired fails the expiry check', async () => {
    const { idToken } = await badToken('expired');
    await expect(verify(idToken)).rejects.toMatchObject({ code: 'ERR_JWT_EXPIRED' });
  });

  it('wrong_nonce is validly signed but carries another nonce', async () => {
    const { idToken, tx } = await badToken('wrong_nonce');
    const claims = await verify(idToken);
    expect(claims['nonce']).toEqual(expect.any(String));
    expect(claims['nonce']).not.toBe(tx.nonce);
  });

  it('email_unverified is validly signed but says email_verified: false', async () => {
    const { idToken } = await badToken('email_unverified');
    expect((await verify(idToken))['email_verified']).toBe(false);
  });

  it('bad_signature names a published key but does not verify', async () => {
    const { idToken } = await badToken('bad_signature');
    const { keys } = (await (await fetch(`${provider.issuer}/jwks`)).json()) as { keys: { kid: string }[] };
    expect(keys.map((key) => key.kid)).toContain(decodeProtectedHeader(idToken).kid);
    await expect(verify(idToken)).rejects.toMatchObject({ code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' });
  });

  it('rotated_key is signed by a key that is not in the JWKS', async () => {
    const { idToken } = await badToken('rotated_key');
    const { keys } = (await (await fetch(`${provider.issuer}/jwks`)).json()) as { keys: { kid: string }[] };
    expect(keys.map((key) => key.kid)).not.toContain(decodeProtectedHeader(idToken).kid);
    await expect(verify(idToken)).rejects.toMatchObject({ code: 'ERR_JWKS_NO_MATCHING_KEY' });
  });

  it('queues several bad tokens in order', async () => {
    provider.control.failNextIdToken('email_unverified', { times: 2 });
    provider.control.failNextIdToken('wrong_nonce');
    const seen = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const { idToken, tx } = await signIn();
      const claims = decodeJwt(idToken);
      seen.push(
        claims['email_verified'] === false ? 'unverified' : claims['nonce'] === tx.nonce ? 'good' : 'nonce',
      );
    }
    expect(seen).toEqual(['unverified', 'unverified', 'nonce', 'good']);
  });
});

describe('key rotation', () => {
  it('signs with a new key that a relying party finds by re-fetching the JWKS', async () => {
    const before = await signIn();
    const cached = createRemoteJWKSet(new URL(`${provider.issuer}/jwks`), { cooldownDuration: 0 });
    const options = { issuer: provider.issuer, audience: CLIENT_ID, currentDate: clock };
    await jwtVerify(before.idToken, cached, options);

    await provider.control.rotateKey();
    const after = await signIn();
    expect(decodeProtectedHeader(after.idToken).kid).not.toBe(decodeProtectedHeader(before.idToken).kid);
    // The cached set does not know the new kid yet: it fetches again and then verifies both.
    await expect(jwtVerify(after.idToken, cached, options)).resolves.toBeDefined();
    await expect(jwtVerify(before.idToken, cached, options)).resolves.toBeDefined();

    await provider.control.rotateKey({ dropOld: true });
    const { keys } = (await (await fetch(`${provider.issuer}/jwks`)).json()) as { keys: { kid: string }[] };
    expect(keys).toHaveLength(1);
    await expect(verify(after.idToken)).rejects.toMatchObject({ code: 'ERR_JWKS_NO_MATCHING_KEY' });
    await expect(verify((await signIn()).idToken)).resolves.toBeDefined();
  });
});

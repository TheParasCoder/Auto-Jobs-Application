import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { CryptoKey, JWK } from 'jose';

/**
 * An OpenID Provider for tests and local development, standing in for Google: discovery, an authorization
 * endpoint that approves a configured demo identity, a token endpoint (client secret, single-use codes,
 * PKCE S256) that returns RS256 ID tokens, and a JWKS. It can be told to mint tokens a relying party must reject.
 * It never talks to the network and knows only invented people.
 */

export interface MockOidcUser {
  readonly sub: string;
  readonly email: string;
  readonly name: string;
  /** Default true. */
  readonly emailVerified?: boolean;
}

/** The invented people of the fixtures, with Google-style numeric subjects. The first one is approved by default. */
export const MOCK_OIDC_DEFAULT_USERS: readonly MockOidcUser[] = [
  { sub: '110000000000000000001', email: 'asha.verma@example.com', name: 'Asha Verma' },
  { sub: '110000000000000000002', email: 'rohan.mehta@example.com', name: 'Rohan Mehta' },
];

export const MOCK_OIDC_BAD_TOKEN_MODES = [
  /** `aud` names another client. */
  'wrong_audience',
  /** `iss` names another issuer. */
  'wrong_issuer',
  /** `exp` lies one hour in the past. */
  'expired',
  /** `nonce` is not the one of the authorization request. */
  'wrong_nonce',
  /** `email_verified` is false. */
  'email_unverified',
  /** Signed by the published key, then the signature is altered. */
  'bad_signature',
  /** Signed by a key that has been rotated out: its `kid` is not in the JWKS, however often it is re-fetched. */
  'rotated_key',
] as const;
export type MockOidcBadTokenMode = (typeof MOCK_OIDC_BAD_TOKEN_MODES)[number];

export interface MockOidcStats {
  readonly discovery: number;
  readonly jwks: number;
  readonly authorize: number;
  readonly token: number;
  /** ID tokens issued (including the deliberately bad ones). */
  readonly idTokens: number;
}

export interface MockOidcControl {
  /** The next ID token (or the next `times`) is minted wrong in the given way. Calls queue up in order. */
  failNextIdToken(mode: MockOidcBadTokenMode, options?: { readonly times?: number }): void;
  /**
   * A genuine key rotation: later tokens are signed by a new key with a new `kid`. With `dropOld` (default
   * false) the previous keys leave the JWKS. A relying party must re-fetch the JWKS and accept the new tokens.
   */
  rotateKey(options?: { readonly dropOld?: boolean }): Promise<void>;
  /** The identity `/authorize` approves (a `sub`). `null` makes it show the account list instead. */
  selectUser(sub: string | null): void;
  /** The next authorization request comes back with `error=access_denied`. */
  denyNextConsent(): void;
  /** The last ID token issued (compact JWS); `null` before the first one. */
  lastIdToken(): string | null;
  stats(): MockOidcStats;
  /** Clears queued modes, pending codes, the selected identity, counters and the last token. Keys stay. */
  reset(): void;
}

export interface MockOidcHandlerOptions {
  /** Path prefix the provider is mounted under, e.g. `/oidc`. Default: the root. */
  readonly prefix?: string;
  /** The issuer identifier: the address callers use for the mount point, without a trailing slash. */
  readonly issuer: string | (() => string);
  readonly clientId: string;
  readonly clientSecret: string;
  /** Exact-match allowlist. */
  readonly redirectUris: readonly string[];
  readonly users?: readonly MockOidcUser[];
  readonly now?: () => Date;
}

/** Same convention as the other fixture handlers: `false` means "not my path", `true` means answered. */
export type MockOidcHandler = ((req: IncomingMessage, res: ServerResponse) => boolean) & {
  readonly control: MockOidcControl;
};

interface SigningKey {
  readonly kid: string;
  readonly privateKey: CryptoKey;
  readonly publicJwk: JWK;
}

interface IssuedCode {
  readonly user: MockOidcUser;
  readonly nonce: string | null;
  readonly codeChallenge: string;
  readonly redirectUri: string;
  readonly scope: string;
  readonly expiresAt: number;
}

const CODE_LIFETIME_SECONDS = 60;
const ID_TOKEN_LIFETIME_SECONDS = 3600;
const MAX_TOKEN_BODY_BYTES = 16 * 1024;
const MAX_PENDING_CODES = 1000;
const MAX_QUEUED_MODES = 1000;

async function newSigningKey(): Promise<SigningKey> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { modulusLength: 2048 });
  const kid = randomBytes(12).toString('base64url');
  return { kid, privateKey, publicJwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' } };
}

function sameSecret(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(text);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sendHtml(res: ServerResponse, status: number, title: string, body: string): void {
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${escapeHtml(title)}</title></head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
${body}
<p>Mock sign-in service for tests. These accounts are not real people.</p>
</main>
</body>
</html>
`;
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(html),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(html);
}

function readSmallBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_TOKEN_BODY_BYTES) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('close', () => resolve(null));
  });
}

/** `client_secret_basic` credentials, if the request carries them. */
function basicCredentials(req: IncomingMessage): { id: string; secret: string } | null {
  const match = /^Basic ([A-Za-z0-9+/=]{1,2048})$/.exec(req.headers.authorization ?? '');
  if (!match?.[1]) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon === -1) return null;
  try {
    return {
      id: decodeURIComponent(decoded.slice(0, colon)),
      secret: decodeURIComponent(decoded.slice(colon + 1)),
    };
  } catch {
    return null;
  }
}

/** Replaces the signature of a compact JWS by a different one of the same length. */
function breakSignature(jws: string): string {
  const [header, payload, signature] = jws.split('.');
  const bytes = Buffer.from(signature ?? '', 'base64url');
  for (let index = 0; index < Math.min(bytes.length, 8); index += 1)
    bytes[index] = (bytes[index] ?? 0) ^ 0xff;
  return `${header}.${payload}.${bytes.toString('base64url')}`;
}

export async function createMockOidcHandler(options: MockOidcHandlerOptions): Promise<MockOidcHandler> {
  const { clientId, clientSecret, issuer: issuerOption } = options;
  if (clientId === '' || clientSecret === '')
    throw new Error('The mock OpenID provider needs a client id and secret.');
  const redirectUris = new Set(options.redirectUris);
  const users = options.users ?? MOCK_OIDC_DEFAULT_USERS;
  const [defaultUser] = users;
  if (!defaultUser) throw new Error('The mock OpenID provider needs at least one user.');
  const now = options.now ?? ((): Date => new Date());
  const seconds = (): number => Math.floor(now().getTime() / 1000);
  const trimmedPrefix = (options.prefix ?? '').replace(/^\/+|\/+$/g, '');
  const prefix = trimmedPrefix === '' ? '' : `/${trimmedPrefix}`;
  const issuer = (): string =>
    (typeof issuerOption === 'function' ? issuerOption() : issuerOption).replace(/\/+$/, '');

  // --- State -------------------------------------------------------------------------------

  let keys: SigningKey[] = [await newSigningKey()];
  let retiredKey: SigningKey | null = null;
  const codes = new Map<string, IssuedCode>();
  let modes: MockOidcBadTokenMode[] = [];
  let selected: MockOidcUser | null = defaultUser;
  let denyConsent = false;
  let lastIdToken: string | null = null;
  const counters = { discovery: 0, jwks: 0, authorize: 0, token: 0, idTokens: 0 };

  const control: MockOidcControl = {
    failNextIdToken(mode, failOptions = {}) {
      if (!MOCK_OIDC_BAD_TOKEN_MODES.includes(mode)) throw new TypeError('Unknown bad-token mode.');
      const times = failOptions.times ?? 1;
      if (!Number.isInteger(times) || times < 1 || modes.length + times > MAX_QUEUED_MODES) {
        throw new RangeError('times must be a positive integer.');
      }
      for (let index = 0; index < times; index += 1) modes.push(mode);
    },
    async rotateKey(rotation = {}) {
      const next = await newSigningKey();
      keys = rotation.dropOld === true ? [next] : [...keys, next];
    },
    selectUser(sub) {
      if (sub === null) {
        selected = null;
        return;
      }
      const user = users.find((candidate) => candidate.sub === sub);
      if (!user) throw new RangeError('No such user.');
      selected = user;
    },
    denyNextConsent() {
      denyConsent = true;
    },
    lastIdToken: () => lastIdToken,
    stats: () => ({ ...counters }),
    reset() {
      modes = [];
      codes.clear();
      selected = defaultUser;
      denyConsent = false;
      lastIdToken = null;
      for (const name of Object.keys(counters) as (keyof typeof counters)[]) counters[name] = 0;
    },
  };

  // --- Endpoints ---------------------------------------------------------------------------

  function discovery(res: ServerResponse): void {
    counters.discovery += 1;
    const base = issuer();
    sendJson(
      res,
      200,
      {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        jwks_uri: `${base}/jwks`,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'email', 'profile'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
        code_challenge_methods_supported: ['S256'],
        claims_supported: ['aud', 'email', 'email_verified', 'exp', 'iat', 'iss', 'name', 'nonce', 'sub'],
        authorization_response_iss_parameter_supported: true,
      },
      { 'cache-control': 'public, max-age=300' },
    );
  }

  function jwks(res: ServerResponse): void {
    counters.jwks += 1;
    // Short lived on purpose: relying parties must cope with a rotation.
    sendJson(res, 200, { keys: keys.map((key) => key.publicJwk) }, { 'cache-control': 'public, max-age=60' });
  }

  function authorize(res: ServerResponse, query: URLSearchParams): void {
    counters.authorize += 1;
    // Like Google: a wrong client or redirect URI gets an error page, never a redirect.
    const redirectUri = query.get('redirect_uri');
    if (query.get('client_id') !== clientId) {
      return sendHtml(res, 400, 'Sign-in error', '<p>Error: <code>invalid_client</code></p>');
    }
    if (redirectUri === null || !redirectUris.has(redirectUri)) {
      return sendHtml(res, 400, 'Sign-in error', '<p>Error: <code>redirect_uri_mismatch</code></p>');
    }

    const back = new URL(redirectUri);
    const state = query.get('state');
    if (state !== null) back.searchParams.set('state', state);
    back.searchParams.set('iss', issuer());
    const fail = (code: string): void => {
      back.searchParams.set('error', code);
      res.writeHead(302, { location: back.href, 'cache-control': 'no-store' }).end();
    };

    const scope = query.get('scope') ?? '';
    if (query.get('response_type') !== 'code') return fail('unsupported_response_type');
    if (!scope.split(' ').includes('openid')) return fail('invalid_scope');
    const codeChallenge = query.get('code_challenge');
    if (query.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge ?? '')) {
      return fail('invalid_request');
    }
    if (denyConsent) {
      denyConsent = false;
      return fail('access_denied');
    }

    // `login_hint` (a subject or an email address) picks the account; otherwise the selected identity is approved.
    const hint = query.get('login_hint');
    const hinted = hint === null ? undefined : users.find((user) => user.sub === hint || user.email === hint);
    const user = hinted ?? (hint === null ? selected : null);
    if (!user) {
      const links = users
        .map((candidate) => {
          const choice = new URLSearchParams(query);
          choice.set('login_hint', candidate.sub);
          const href = `${issuer()}/authorize?${choice.toString()}`;
          return `<li><a href="${escapeHtml(href)}">${escapeHtml(candidate.name)} (${escapeHtml(candidate.email)})</a></li>`;
        })
        .join('\n');
      return sendHtml(res, 200, 'Choose an account', `<ul>\n${links}\n</ul>`);
    }

    if (codes.size >= MAX_PENDING_CODES) {
      const oldest = codes.keys().next();
      if (!oldest.done) codes.delete(oldest.value);
    }
    const code = randomBytes(24).toString('base64url');
    codes.set(code, {
      user,
      nonce: query.get('nonce'),
      codeChallenge: codeChallenge ?? '',
      redirectUri,
      scope,
      expiresAt: seconds() + CODE_LIFETIME_SECONDS,
    });
    back.searchParams.set('code', code);
    res.writeHead(302, { location: back.href, 'cache-control': 'no-store' }).end();
  }

  async function mintIdToken(issued: IssuedCode, accessToken: string): Promise<string> {
    const mode = modes.shift();
    const iat = seconds();
    const claims: Record<string, unknown> = {
      iss: issuer(),
      aud: clientId,
      azp: clientId,
      sub: issued.user.sub,
      email: issued.user.email,
      email_verified: issued.user.emailVerified ?? true,
      name: issued.user.name,
      at_hash: createHash('sha256').update(accessToken).digest().subarray(0, 16).toString('base64url'),
      iat,
      exp: iat + ID_TOKEN_LIFETIME_SECONDS,
      ...(issued.nonce === null ? {} : { nonce: issued.nonce }),
    };
    let key = keys.at(-1);
    if (!key) throw new Error('No signing key.');

    switch (mode) {
      case 'wrong_audience':
        claims['aud'] = 'another-client.apps.example.invalid';
        claims['azp'] = 'another-client.apps.example.invalid';
        break;
      case 'wrong_issuer':
        claims['iss'] = 'https://another-issuer.example.invalid';
        break;
      case 'expired':
        claims['iat'] = iat - 2 * ID_TOKEN_LIFETIME_SECONDS;
        claims['exp'] = iat - ID_TOKEN_LIFETIME_SECONDS;
        break;
      case 'wrong_nonce':
        claims['nonce'] = 'not-the-nonce-of-this-transaction';
        break;
      case 'email_unverified':
        claims['email_verified'] = false;
        break;
      case 'rotated_key':
        retiredKey ??= await newSigningKey();
        key = retiredKey;
        break;
      case 'bad_signature':
      case undefined:
        break;
    }

    const signed = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: key.kid, typ: 'JWT' })
      .sign(key.privateKey);
    const idToken = mode === 'bad_signature' ? breakSignature(signed) : signed;
    counters.idTokens += 1;
    lastIdToken = idToken;
    return idToken;
  }

  async function token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    counters.token += 1;
    const raw = await readSmallBody(req);
    if (raw === null) {
      if (!res.destroyed) sendJson(res, 400, { error: 'invalid_request' });
      return;
    }
    const form = new URLSearchParams(raw);
    const basic = basicCredentials(req);
    const presentedId = basic?.id ?? form.get('client_id');
    const presentedSecret = basic?.secret ?? form.get('client_secret');
    if (presentedId !== clientId || presentedSecret === null || !sameSecret(presentedSecret, clientSecret)) {
      return sendJson(res, 401, { error: 'invalid_client' }, { 'www-authenticate': 'Basic' });
    }
    if (form.get('grant_type') !== 'authorization_code') {
      return sendJson(res, 400, { error: 'unsupported_grant_type' });
    }

    const code = form.get('code') ?? '';
    const issued = codes.get(code);
    codes.delete(code); // single use, whatever happens next
    if (!issued || issued.expiresAt <= seconds()) {
      return sendJson(res, 400, {
        error: 'invalid_grant',
        error_description: 'Unknown, used or expired code.',
      });
    }
    if (form.get('redirect_uri') !== issued.redirectUri) {
      return sendJson(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch.' });
    }
    const verifier = form.get('code_verifier');
    if (verifier === null || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
      return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Missing code verifier.' });
    }
    if (createHash('sha256').update(verifier).digest('base64url') !== issued.codeChallenge) {
      return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid code verifier.' });
    }

    const accessToken = `mock-at-${randomBytes(24).toString('base64url')}`;
    const idToken = await mintIdToken(issued, accessToken);
    sendJson(
      res,
      200,
      {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ID_TOKEN_LIFETIME_SECONDS,
        scope: issued.scope,
        id_token: idToken,
      },
      { pragma: 'no-cache' },
    );
  }

  // --- Routing -----------------------------------------------------------------------------

  async function route(req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<void> {
    const method = req.method ?? 'GET';
    const allow = (expected: string): boolean => {
      if (method === expected) return true;
      sendJson(res, 405, { error: 'method_not_allowed' }, { allow: expected });
      return false;
    };
    switch (path) {
      case '/.well-known/openid-configuration':
        if (allow('GET')) discovery(res);
        return;
      case '/jwks':
        if (allow('GET')) jwks(res);
        return;
      case '/authorize':
        if (allow('GET')) authorize(res, url.searchParams);
        return;
      case '/token':
        if (allow('POST')) await token(req, res);
        return;
      default:
        sendJson(res, 404, { error: 'not_found' });
    }
  }

  const handler = (req: IncomingMessage, res: ServerResponse): boolean => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://fixture.invalid');
    } catch {
      return false;
    }
    const { pathname } = url;
    if (prefix !== '' && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false;
    route(req, res, url, pathname.slice(prefix.length)).catch(() => {
      if (res.headersSent) res.destroy();
      else sendJson(res, 500, { error: 'server_error' });
    });
    return true;
  };

  return Object.assign(handler, { control });
}

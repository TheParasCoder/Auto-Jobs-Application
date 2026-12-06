import { isSafeFetchError, safeFetch, SAFE_FETCH_METHODS, SAFE_FETCH_REQUEST_HEADERS } from '@jaa/platform';
import type { AppConfig, SafeFetchMethod } from '@jaa/platform';
import * as client from 'openid-client';

import { GOOGLE_ISSUER, GOOGLE_OIDC_HOSTS } from './constants';

const OIDC_TIMEOUT_SECONDS = 10;
/** Seconds of clock difference tolerated when checking `exp` / `iat` of an ID token. */
const OIDC_CLOCK_TOLERANCE_SECONDS = 10;
const BODYLESS_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);
const DROPPED_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  'content-encoding',
  'content-length',
  'transfer-encoding',
]);

interface OidcTarget {
  issuer: URL;
  allowedHosts: string[];
  /** Development and tests only: the mock provider listens on plain http on loopback. */
  insecure: boolean;
}

function target(config: AppConfig): OidcTarget {
  const override = config.env === 'production' ? null : config.auth.oidcIssuerOverride;
  if (override === null) {
    return { issuer: new URL(GOOGLE_ISSUER), allowedHosts: [...GOOGLE_OIDC_HOSTS], insecure: false };
  }
  const issuer = new URL(override);
  return { issuer, allowedHosts: [issuer.host], insecure: issuer.protocol === 'http:' };
}

/**
 * Every request of the OpenID client goes through the hardened fetch: fixed host allowlist, no
 * redirects, private addresses refused, size and time caps.
 */
function hardenedFetch(allowedHosts: readonly string[], insecure: boolean): client.CustomFetch {
  return async (url, options) => {
    const method = options.method.toUpperCase();
    if (!(SAFE_FETCH_METHODS as readonly string[]).includes(method)) {
      throw new TypeError('Unsupported request method.');
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(options.headers)) {
      if ((SAFE_FETCH_REQUEST_HEADERS as readonly string[]).includes(name.toLowerCase()))
        headers[name] = value;
    }
    const body = options.body;
    let payload: string | Uint8Array | undefined;
    if (body === null || body === undefined) payload = undefined;
    else if (typeof body === 'string' || body instanceof Uint8Array) payload = body;
    else if (body instanceof URLSearchParams) payload = body.toString();
    else throw new TypeError('Unsupported request body.');

    const response = await safeFetch(url, {
      allowedHosts,
      method: method as SafeFetchMethod,
      headers,
      ...(payload === undefined ? {} : { body: payload }),
      timeoutMs: OIDC_TIMEOUT_SECONDS * 1000,
      maxResponseBytes: 262_144,
      maxRedirects: 0,
      allowLoopbackHttp: insecure,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const responseHeaders = new Headers();
    for (const [name, value] of Object.entries(response.headers)) {
      if (!DROPPED_RESPONSE_HEADERS.has(name)) responseHeaders.set(name, value);
    }
    return new Response(BODYLESS_STATUSES.has(response.status) ? null : Buffer.from(response.bytes), {
      status: response.status,
      headers: responseHeaders,
    });
  };
}

// One client configuration per process and config (discovery document + JWKS cache live in it).
const configurations = new WeakMap<AppConfig, Promise<client.Configuration>>();

/**
 * The OpenID client for the Google leg, discovered on first use. A failed discovery is not cached, so
 * the next sign-in tries again. Throws when Google sign-in is not configured.
 */
export function oidcConfiguration(config: AppConfig): Promise<client.Configuration> {
  const cached = configurations.get(config);
  if (cached !== undefined) return cached;
  const google = config.auth.google;
  if (google === null) return Promise.reject(new Error('Google sign-in is not configured'));
  const { issuer, allowedHosts, insecure } = target(config);
  const created = client.discovery(
    issuer,
    google.clientId,
    { client_secret: google.clientSecret, [client.clockTolerance]: OIDC_CLOCK_TOLERANCE_SECONDS },
    client.ClientSecretPost(google.clientSecret),
    {
      // Without enableNonRepudiationChecks the library trusts TLS and does not verify the ID token signature.
      execute: insecure
        ? [client.enableNonRepudiationChecks, client.allowInsecureRequests]
        : [client.enableNonRepudiationChecks],
      timeout: OIDC_TIMEOUT_SECONDS,
      [client.customFetch]: hardenedFetch(allowedHosts, insecure),
    },
  );
  configurations.set(config, created);
  created.catch(() => {
    if (configurations.get(config) === created) configurations.delete(config);
  });
  return created;
}

/** A code that is safe to log for a failed OpenID step: never the message, which can quote claim values. */
export function oidcErrorCode(error: unknown): string {
  if (isSafeFetchError(error)) return `fetch_${error.code}`;
  if (typeof error === 'object' && error !== null) {
    const record = error as { code?: unknown; error?: unknown; cause?: unknown };
    if (typeof record.code === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(record.code)) return record.code;
    if (typeof record.error === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(record.error)) return record.error;
    if (isSafeFetchError(record.cause)) return `fetch_${record.cause.code}`;
  }
  return 'oidc_error';
}

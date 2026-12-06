// Helpers shared by the auth integration tests: they play the extension and the browser.
import { pkceChallenge, randomToken } from '@jaa/platform';

import type { AppContext } from '../../context';
import { completeGoogleCallback, redeemHandoff, startAuth } from '../index';
import type { AuthStartInput, StartAuthResult } from '../index';

export interface ExtensionSide {
  codeVerifier: string;
  extState: string;
  query: AuthStartInput;
}

/** What the extension generates before it opens the sign-in window. */
export function extensionSide(ctx: AppContext, overrides: Partial<AuthStartInput> = {}): ExtensionSide {
  const codeVerifier = randomToken('', 48);
  const extState = randomToken('', 24);
  return {
    codeVerifier,
    extState,
    query: {
      redirect_uri: ctx.config.auth.allowedExtensionRedirects[0] ?? '',
      state: extState,
      code_challenge: pkceChallenge(codeVerifier),
      code_challenge_method: 'S256',
      ...overrides,
    },
  };
}

export interface ProviderResponse {
  code?: string;
  state?: string;
  error?: string;
  iss?: string;
}

/** Follows the redirect to the (mock) provider like a browser and returns the callback parameters it sends back. */
export async function visitProvider(location: string): Promise<ProviderResponse> {
  const response = await fetch(location, { redirect: 'manual' });
  const back = response.headers.get('location');
  if (response.status !== 302 || back === null) {
    throw new Error(`the provider answered ${response.status} instead of redirecting back`);
  }
  const params = new URL(back).searchParams;
  const out: ProviderResponse = {};
  for (const key of ['code', 'state', 'error', 'iss'] as const) {
    const value = params.get(key);
    if (value !== null) out[key] = value;
  }
  return out;
}

export interface GoogleLeg {
  ext: ExtensionSide;
  started: Extract<StartAuthResult, { kind: 'redirect' }>;
  response: ProviderResponse;
}

/** Start + the provider's answer, stopping before our callback. */
export async function googleUntilCallback(ctx: AppContext): Promise<GoogleLeg> {
  const ext = extensionSide(ctx);
  const started = await startAuth(ctx, 'google', ext.query);
  if (started.kind !== 'redirect') throw new Error('expected a redirect');
  return { ext, started, response: await visitProvider(started.location) };
}

/** The parameters of the redirect back to the extension. */
export function extensionRedirect(location: string): { base: string; params: Record<string, string> } {
  const url = new URL(location);
  return { base: `${url.origin}${url.pathname}`, params: Object.fromEntries(url.searchParams.entries()) };
}

/** The whole Google flow up to a session. */
export async function googleSignIn(ctx: AppContext) {
  const leg = await googleUntilCallback(ctx);
  const { location } = await completeGoogleCallback(ctx, leg.response, leg.started.bindingCookie.value);
  const { params } = extensionRedirect(location);
  if (params['code'] === undefined) throw new Error(`sign-in failed: ${params['error'] ?? 'no code'}`);
  return redeemHandoff(
    ctx,
    { code: params['code'], codeVerifier: leg.ext.codeVerifier },
    { origin: ctx.config.security.allowedOrigins[0] ?? null },
  );
}

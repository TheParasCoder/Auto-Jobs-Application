// Sign-in, owned by the side-panel page (the service worker has no auth role).
// PKCE verifier and state exist only in local variables for the duration of one flow: they are never
// written to storage, the DOM or a log. Tokens go to chrome.storage.session through session-store only.
import type { AuthProviderInfo } from '@jaa/contracts';
import { api, ApiError, AUTH_TIMEOUT_MS } from './api-client';
import { authRedirectUrl, launchAuthFlow } from './chrome';
import { API_ORIGIN } from './config';
import { clearSession, parseSession, writeSession } from './session-store';
import { announce } from '../state/announce';

export type SignInOutcome =
  | { status: 'signed_in' }
  /** The user closed the window or declined: not an error. */
  | { status: 'cancelled' }
  /** A sign-in window is already open. */
  | { status: 'busy' }
  | { status: 'offline' }
  | { status: 'error'; code: string; message: string };

export const GOOGLE_PROVIDER_ID = 'google';
/** The Google option is always offered; every other start path comes from the server's provider list. */
export const GOOGLE_START_PATH = '/v1/auth/google/start';

/** The only shape a start page may have: nothing from the server can point the flow elsewhere. */
const START_PATH = /^\/v1\/auth\/[a-z]+\/start$/;

export function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function randomToken(byteLength: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

const failed = (code: string, message: string): SignInOutcome => ({ status: 'error', code, message });

const NOT_VERIFIED = 'Sign-in could not be verified. Please try again.';
const NOT_COMPLETED = 'Sign-in did not complete. Please try again.';

let flowPending = false;

export function isSignInPending(): boolean {
  return flowPending;
}

/**
 * Runs one sign-in flow. Call only from a click: signing in is always an explicit action.
 * @param startPath the provider's start page on the API (`startPath` of an `authProviders` entry)
 */
export async function signIn(startPath: string = GOOGLE_START_PATH): Promise<SignInOutcome> {
  if (!START_PATH.test(startPath))
    return failed('validation_failed', 'This sign-in option is not available.');
  if (flowPending) return { status: 'busy' };
  if (!navigator.onLine) return { status: 'offline' };
  flowPending = true;
  try {
    return await runFlow(startPath);
  } finally {
    flowPending = false;
  }
}

async function runFlow(startPath: string): Promise<SignInOutcome> {
  const codeVerifier = randomToken(32); // 43 url-safe characters
  const state = randomToken(24);
  const redirectUri = authRedirectUrl();

  const start = new URL(startPath, API_ORIGIN);
  start.searchParams.set('redirect_uri', redirectUri);
  start.searchParams.set('state', state);
  start.searchParams.set('code_challenge', await pkceChallenge(codeVerifier));
  start.searchParams.set('code_challenge_method', 'S256');

  let finalUrl: string | undefined;
  try {
    finalUrl = await launchAuthFlow(start.href);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    // "The user did not approve access." is what Chrome reports when the window is closed.
    if (/did not approve|cancel|closed/i.test(message)) return { status: 'cancelled' };
    if (/only one web auth flow/i.test(message)) return { status: 'busy' };
    if (!navigator.onLine) return { status: 'offline' };
    if (/could not be loaded/i.test(message)) {
      return failed(
        'network_error',
        'The sign-in page could not be loaded. Check your connection and try again.',
      );
    }
    return failed('auth_provider_error', NOT_COMPLETED);
  }
  if (finalUrl === undefined) return { status: 'cancelled' };

  let result: URL;
  let expected: URL;
  try {
    result = new URL(finalUrl);
    expected = new URL(redirectUri);
  } catch {
    return failed('auth_state_invalid', NOT_VERIFIED);
  }
  if (result.origin !== expected.origin || result.pathname !== expected.pathname) {
    return failed('auth_state_invalid', NOT_VERIFIED);
  }
  const errorCode = result.searchParams.get('error');
  if (errorCode === 'auth_cancelled') return { status: 'cancelled' };
  if (errorCode !== null) {
    return failed(
      /^[a-z_]{1,64}$/.test(errorCode) ? errorCode : 'auth_provider_error',
      errorCode === 'email_not_verified'
        ? 'Your Google account email is not verified. Verify it with Google, then sign in again.'
        : NOT_COMPLETED,
    );
  }
  // The state proves this redirect answers the flow started above; anything else is dropped unredeemed.
  if (result.searchParams.get('state') !== state) return failed('auth_state_invalid', NOT_VERIFIED);
  const code = result.searchParams.get('code');
  if (code === null || code === '' || code.length > 512) return failed('auth_handoff_invalid', NOT_VERIFIED);

  try {
    const body = await api.call('authRedeem', { body: { code, codeVerifier }, timeoutMs: AUTH_TIMEOUT_MS });
    // The compile-time type is a promise of the server, not a check: validate before storing.
    const session = parseSession(body);
    if (session === null) return failed('invalid_response', NOT_COMPLETED);
    await writeSession(session);
    return { status: 'signed_in' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.kind !== 'api' && !navigator.onLine) return { status: 'offline' };
      return failed(error.code, error.message);
    }
    return failed('internal_error', NOT_COMPLETED);
  }
}

/** Revokes the session on the server when it can, and always forgets it locally. */
export async function signOut(): Promise<void> {
  try {
    await api.call('authLogout', { timeoutMs: AUTH_TIMEOUT_MS });
  } catch {
    // Signing out must work offline too; the server session then ends by its own idle expiry.
  }
  await clearSession('signed_out');
  // The live region outlives the account: it must not still say what the last screen said.
  announce('Signed out');
}

/** Throws when the server could not be told: "everywhere" must not be claimed without it. */
export async function signOutEverywhere(): Promise<void> {
  await api.call('authRevokeAll', { timeoutMs: AUTH_TIMEOUT_MS });
  await clearSession('signed_out');
  announce('Signed out on all your devices');
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Which sign-in options this server really offers (no authentication needed). */
export async function listAuthProviders(signal?: AbortSignal): Promise<AuthProviderInfo[]> {
  const body: unknown = await api.call('authProviders', signal === undefined ? {} : { signal });
  const list: unknown[] = isRecord(body) && Array.isArray(body.providers) ? body.providers : [];
  // Entries that are not exactly what the contract promises are dropped, not trusted.
  return list.filter(
    (entry): entry is AuthProviderInfo =>
      isRecord(entry) &&
      typeof entry.id === 'string' &&
      typeof entry.displayName === 'string' &&
      typeof entry.startPath === 'string' &&
      START_PATH.test(entry.startPath),
  );
}

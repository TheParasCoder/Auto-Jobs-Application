import { MAX_COMPANY_NAME, MAX_EMAIL_LENGTH } from '@jaa/contracts';
import { users } from '@jaa/db';
import { AppError } from '@jaa/platform';
import * as client from 'openid-client';

import type { AppContext } from '../context';
import { googleAuthAllowed, googleRedirectUri } from './constants';
import { oidcConfiguration, oidcErrorCode } from './oidc';
import { claimAuthTransaction, failAuthTransaction, issueHandoff } from './transactions';
import type { AuthTransactionRow } from './transactions';

const MAX_SUBJECT_LENGTH = 255;

export function googleNotOffered(): AppError {
  return new AppError('feature_disabled', 'This sign-in method is not available.');
}

async function discover(ctx: AppContext): Promise<client.Configuration> {
  try {
    return await oidcConfiguration(ctx.config);
  } catch (error) {
    ctx.logger.error('sign-in provider discovery failed', { code: oidcErrorCode(error) });
    throw new AppError('auth_provider_error', 'The sign-in provider is not reachable. Try again later.');
  }
}

/** The parameters of the Google leg: our own PKCE verifier and nonce, and where to send the browser. */
export async function buildGoogleAuthorization(
  ctx: AppContext,
): Promise<{ nonce: string; codeVerifier: string; authorizationUrl: (state: string) => string }> {
  if (!googleAuthAllowed(ctx.config)) throw googleNotOffered();
  const configuration = await discover(ctx);
  const nonce = client.randomNonce();
  const codeVerifier = client.randomPKCECodeVerifier();
  const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
  return {
    nonce,
    codeVerifier,
    authorizationUrl: (state) =>
      client
        .buildAuthorizationUrl(configuration, {
          // Exactly the registered URI, from configuration. No access_type: no Google refresh token is wanted.
          redirect_uri: googleRedirectUri(ctx.config),
          scope: 'openid email profile',
          state,
          nonce,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          prompt: 'select_account',
        })
        .toString(),
  };
}

export interface GoogleCallbackQuery {
  code?: string;
  state?: string;
  error?: string;
  /** RFC 9207 issuer of the authorization response. Pass it through when the provider sent it. */
  iss?: string;
}

interface VerifiedIdentity {
  issuer: string;
  subject: string;
  email: string;
  displayName: string | null;
}

async function exchangeCode(
  ctx: AppContext,
  tx: AuthTransactionRow,
  query: Required<Pick<GoogleCallbackQuery, 'code' | 'state'>> & Pick<GoogleCallbackQuery, 'iss'>,
): Promise<
  | { ok: true; identity: VerifiedIdentity }
  | { ok: false; code: 'auth_provider_error' | 'email_not_verified'; reason: string }
> {
  let configuration: client.Configuration;
  try {
    configuration = await oidcConfiguration(ctx.config);
  } catch (error) {
    return { ok: false, code: 'auth_provider_error', reason: oidcErrorCode(error) };
  }
  // Origin and path come from configuration (the library sends them as redirect_uri); only the
  // response parameters come from the request.
  const currentUrl = new URL(googleRedirectUri(ctx.config));
  currentUrl.searchParams.set('code', query.code);
  currentUrl.searchParams.set('state', query.state);
  const metadata = configuration.serverMetadata();
  // This client talks to exactly one issuer, so when the HTTP layer did not hand the `iss` response
  // parameter over, the configured issuer is the only value it could legitimately have had.
  const iss =
    query.iss ??
    (metadata.authorization_response_iss_parameter_supported === true ? metadata.issuer : undefined);
  if (iss !== undefined) currentUrl.searchParams.set('iss', iss);

  let claims: client.IDToken | undefined;
  try {
    // Checks the ID token: signature against the provider's keys, issuer, audience, expiry and nonce.
    const tokens = await client.authorizationCodeGrant(configuration, currentUrl, {
      expectedState: query.state,
      expectedNonce: tx.nonce,
      ...(tx.idpCodeVerifier === null ? {} : { pkceCodeVerifier: tx.idpCodeVerifier }),
      idTokenExpected: true,
    });
    claims = tokens.claims();
    // Google's own tokens are not kept: the product issues its own session.
  } catch (error) {
    return { ok: false, code: 'auth_provider_error', reason: oidcErrorCode(error) };
  }
  if (claims === undefined) return { ok: false, code: 'auth_provider_error', reason: 'id_token_missing' };

  const subject = claims.sub;
  const email = claims['email'];
  const emailVerified = claims['email_verified'];
  const name = claims['name'];
  if (typeof subject !== 'string' || subject === '' || subject.length > MAX_SUBJECT_LENGTH) {
    return { ok: false, code: 'auth_provider_error', reason: 'subject_invalid' };
  }
  if (typeof email !== 'string' || email === '' || email.length > MAX_EMAIL_LENGTH) {
    return { ok: false, code: 'email_not_verified', reason: 'email_missing' };
  }
  // Google documents the claim as a boolean but shows the string form in its example.
  if (emailVerified !== true && emailVerified !== 'true') {
    return { ok: false, code: 'email_not_verified', reason: 'email_not_verified' };
  }
  return {
    ok: true,
    identity: {
      issuer: claims.iss,
      subject,
      email,
      displayName:
        typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, MAX_COMPANY_NAME) : null,
    },
  };
}

/**
 * The provider's redirect back to us. An unknown, expired or reused state, or a browser that did not
 * start the attempt, throws (plain error page). Once the transaction is valid, every outcome is a
 * redirect to the extension: a handoff code on success, an error code otherwise.
 */
export async function completeGoogleCallback(
  ctx: AppContext,
  query: GoogleCallbackQuery,
  bindingCookie: string | null,
): Promise<{ location: string }> {
  if (!googleAuthAllowed(ctx.config)) throw googleNotOffered();
  const tx = await claimAuthTransaction(ctx, 'google', query.state, bindingCookie);

  if (query.error !== undefined && query.error !== '') {
    // The provider's own error text is not passed on: the extension only learns that it was cancelled.
    return failAuthTransaction(ctx, tx, 'auth_cancelled', 'provider_error_response');
  }
  if (query.code === undefined || query.code === '' || query.state === undefined) {
    return failAuthTransaction(ctx, tx, 'auth_provider_error', 'code_missing');
  }

  const result = await exchangeCode(ctx, tx, { code: query.code, state: query.state, iss: query.iss });
  if (!result.ok) return failAuthTransaction(ctx, tx, result.code, result.reason);

  const now = ctx.clock.now();
  const { issuer, subject, email, displayName } = result.identity;
  // Accounts are keyed by issuer + subject, never by e-mail address.
  const [user] = await ctx.db
    .insert(users)
    .values({
      issuer,
      subject,
      email,
      emailVerified: true,
      displayName,
      lastLoginAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [users.issuer, users.subject],
      set: { email, emailVerified: true, displayName, lastLoginAt: now, updatedAt: now },
    })
    .returning({ id: users.id, status: users.status });
  if (user === undefined) throw new AppError('internal_error');
  if (user.status !== 'active') return failAuthTransaction(ctx, tx, 'forbidden', 'user_not_active');

  return issueHandoff(ctx, tx, user.id);
}

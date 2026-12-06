import { AuthStartQuerySchema } from '@jaa/contracts';
import type { AuthProvider, AuthStartQuery, ErrorCode } from '@jaa/contracts';
import { authTransactions } from '@jaa/db';
import { AppError, constantTimeEqual, randomToken, sha256Hex } from '@jaa/platform';
import { and, eq, gt, isNull } from 'drizzle-orm';

import type { AppContext } from '../context';

export type AuthTransactionRow = typeof authTransactions.$inferSelect;

/** The start-page query as the HTTP layer hands it over: unvalidated strings. */
export interface AuthStartInput {
  redirect_uri: string;
  state: string;
  code_challenge: string;
  code_challenge_method: string;
}

export interface BindingCookie {
  value: string;
  maxAgeSeconds: number;
}

const MAX_STATE_INPUT = 512;

function stateInvalid(): AppError {
  return new AppError('auth_state_invalid', 'This sign-in attempt is no longer valid. Start again.');
}

/**
 * Validates a start request. Anything wrong here is thrown, and the API answers with a plain error
 * page: there is no validated address to redirect to yet.
 */
export function validateStartQuery(ctx: AppContext, query: AuthStartInput): AuthStartQuery {
  const parsed = AuthStartQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new AppError('validation_failed', 'The sign-in request is not valid.', {
      details: { fields: [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))] },
    });
  }
  // Exact string match against configuration: no prefix, pattern or normalisation.
  if (!ctx.config.auth.allowedExtensionRedirects.includes(parsed.data.redirect_uri)) {
    throw new AppError(
      'redirect_not_allowed',
      'This sign-in request did not come from an allowed extension.',
    );
  }
  return parsed.data;
}

/** Stores one sign-in attempt. Only hashes of the state and the browser binding are kept. */
export async function createAuthTransaction(
  ctx: AppContext,
  provider: AuthProvider,
  query: AuthStartQuery,
  idp: { nonce: string; codeVerifier: string | null },
): Promise<{ state: string; bindingCookie: BindingCookie }> {
  const now = ctx.clock.now();
  const ttl = ctx.config.auth.transactionTtlSeconds;
  const state = randomToken('');
  const binding = randomToken('');
  await ctx.db.insert(authTransactions).values({
    provider,
    stateHash: sha256Hex(state),
    nonce: idp.nonce,
    idpCodeVerifier: idp.codeVerifier,
    extRedirectUri: query.redirect_uri,
    extState: query.state,
    extCodeChallenge: query.code_challenge,
    browserBindingHash: sha256Hex(binding),
    expiresAt: new Date(now.getTime() + ttl * 1000),
    createdAt: now,
  });
  return { state, bindingCookie: { value: binding, maxAgeSeconds: ttl } };
}

/**
 * Consumes the state (one-time, unexpired) and checks that this browser started the attempt. Every
 * failure throws `auth_state_invalid`: without a valid transaction there is nowhere safe to redirect.
 */
export async function claimAuthTransaction(
  ctx: AppContext,
  provider: AuthProvider,
  state: string | undefined,
  bindingCookie: string | null,
): Promise<AuthTransactionRow> {
  if (state === undefined || state === '' || state.length > MAX_STATE_INPUT) throw stateInvalid();
  const now = ctx.clock.now();
  const [tx] = await ctx.db
    .update(authTransactions)
    .set({ stateConsumedAt: now })
    .where(
      and(
        eq(authTransactions.stateHash, sha256Hex(state)),
        eq(authTransactions.provider, provider),
        isNull(authTransactions.stateConsumedAt),
        gt(authTransactions.expiresAt, now),
      ),
    )
    .returning();
  if (tx === undefined) throw stateInvalid();

  const bound =
    tx.browserBindingHash !== null &&
    bindingCookie !== null &&
    bindingCookie !== '' &&
    constantTimeEqual(sha256Hex(bindingCookie), tx.browserBindingHash);
  if (!bound) {
    await markTransactionError(ctx, tx, 'binding_mismatch');
    throw stateInvalid();
  }
  return tx;
}

async function markTransactionError(ctx: AppContext, tx: AuthTransactionRow, code: string): Promise<void> {
  await ctx.db.update(authTransactions).set({ errorCode: code }).where(eq(authTransactions.id, tx.id));
}

/**
 * Ends a valid transaction without a sign-in: back to the extension with an error code and its own
 * state, nothing else. `reason` is the internal cause kept on the row for operators.
 */
export async function failAuthTransaction(
  ctx: AppContext,
  tx: AuthTransactionRow,
  code: ErrorCode,
  reason: string = code,
): Promise<{ location: string }> {
  await markTransactionError(ctx, tx, reason);
  ctx.logger.info('sign-in not completed', { authTransactionId: tx.id, provider: tx.provider, code, reason });
  const location = new URL(tx.extRedirectUri);
  location.searchParams.set('error', code);
  location.searchParams.set('state', tx.extState);
  return { location: location.toString() };
}

/**
 * Attaches the signed-in user and a one-time handoff code (stored hashed, short-lived) to the
 * transaction and builds the redirect to the extension. It carries the code and the extension's own
 * state, and nothing else: no tokens, no e-mail address.
 */
export async function issueHandoff(
  ctx: AppContext,
  tx: AuthTransactionRow,
  userId: string,
): Promise<{ location: string }> {
  const now = ctx.clock.now();
  const code = randomToken('');
  await ctx.db
    .update(authTransactions)
    .set({
      userId,
      handoffCodeHash: sha256Hex(code),
      handoffExpiresAt: new Date(now.getTime() + ctx.config.auth.handoffCodeTtlSeconds * 1000),
    })
    .where(eq(authTransactions.id, tx.id));
  const location = new URL(tx.extRedirectUri);
  location.searchParams.set('code', code);
  location.searchParams.set('state', tx.extState);
  return { location: location.toString() };
}

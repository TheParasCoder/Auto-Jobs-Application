// The signed-in session. Tokens live ONLY in chrome.storage.session: memory-backed, cleared when the
// browser restarts, never synced, not visible to web pages. Nothing here may write a token anywhere else.
import type { User } from '@jaa/contracts';
import { onStorageChange, storageGet, storageRemove, storageSet } from './chrome';

/** The signed-in user as the API describes it: id, email, display name. */
export type SessionUser = User;

export interface StoredSession {
  accessToken: string;
  /** ISO-8601 */
  accessExpiresAt: string;
  refreshToken: string;
  /** ISO-8601 */
  refreshExpiresAt: string;
  user: SessionUser;
  /**
   * When to refresh the access token ahead of its expiry, as a time on THIS machine's clock (epoch
   * ms); null: never ahead of time, the server's "expired" answer triggers the refresh. Written by the
   * API client when a refresh stores the session, from how long the server said the token lives, so
   * that a wrong local clock cannot make every new token look expired. Absent on a session that came
   * straight from sign-in: then `accessExpiresAt` is compared with the local clock.
   */
  accessRefreshAt?: number | null;
}

/** Why there is no session any more; shown on the Sign In screen. Not sensitive. */
export type SessionEndReason = 'expired' | 'revoked' | 'signed_out' | 'deleted';

export const SESSION_KEY = 'jaa.session';
export const SESSION_END_KEY = 'jaa.sessionEnd';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function parseUser(value: unknown): SessionUser | null {
  if (!isRecord(value) || !nonEmpty(value.id) || !nonEmpty(value.email)) return null;
  return {
    id: value.id,
    email: value.email,
    displayName: nonEmpty(value.displayName) ? value.displayName : null,
  };
}

/** Accepts the body of the redeem response (and a stored session); null when anything is missing. */
export function parseSession(value: unknown): StoredSession | null {
  if (!isRecord(value)) return null;
  const user = parseUser(value.user);
  if (
    user === null ||
    !nonEmpty(value.accessToken) ||
    !nonEmpty(value.accessExpiresAt) ||
    !nonEmpty(value.refreshToken) ||
    !nonEmpty(value.refreshExpiresAt)
  ) {
    return null;
  }
  const refreshAt = value.accessRefreshAt;
  return {
    accessToken: value.accessToken,
    accessExpiresAt: value.accessExpiresAt,
    refreshToken: value.refreshToken,
    refreshExpiresAt: value.refreshExpiresAt,
    user,
    ...(refreshAt === null || (typeof refreshAt === 'number' && Number.isFinite(refreshAt))
      ? { accessRefreshAt: refreshAt }
      : {}),
  };
}

/** The refresh response carries a new token pair; the user is kept (or replaced when the server sends one). */
export function applyRefresh(current: StoredSession, refreshed: unknown): StoredSession | null {
  if (!isRecord(refreshed)) return null;
  // `accessRefreshAt` is this machine's own note about the token: never taken from an answer.
  return parseSession({
    ...refreshed,
    user: parseUser(refreshed.user) ?? current.user,
    accessRefreshAt: undefined,
  });
}

export async function readSession(): Promise<StoredSession | null> {
  return parseSession(await storageGet('session', SESSION_KEY));
}

export async function writeSession(session: StoredSession): Promise<void> {
  await storageSet('session', SESSION_KEY, session);
  await storageRemove('session', SESSION_END_KEY);
}

export async function clearSession(reason: SessionEndReason = 'signed_out'): Promise<void> {
  await storageSet('session', SESSION_END_KEY, reason);
  await storageRemove('session', SESSION_KEY);
}

export async function readSessionEndReason(): Promise<SessionEndReason | null> {
  const value = await storageGet('session', SESSION_END_KEY);
  return value === 'expired' || value === 'revoked' || value === 'signed_out' || value === 'deleted'
    ? value
    : null;
}

/**
 * Fires in every open extension context when the session is written or removed (sign-in, refresh,
 * sign-out, another context detecting a revoked session).
 * @returns unsubscribe
 */
export function onSessionChange(listener: (session: StoredSession | null) => void): () => void {
  return onStorageChange('session', (changes) => {
    const change = changes[SESSION_KEY];
    if (change !== undefined) listener(parseSession(change.newValue));
  });
}

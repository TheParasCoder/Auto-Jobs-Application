import type { ProviderId } from '@jaa/contracts';

export const IDEMPOTENCY_KEY_PREFIX = 'jaa-';
export const IDEMPOTENCY_KEY_HEX_LENGTH = 40;

/** Keeps the `|` separator unambiguous for provider-chosen ids. Ordinary ids are unchanged. */
function escapePart(part: string): string {
  return part.replace(/%/g, '%25').replace(/\|/g, '%7C');
}

/**
 * The string whose SHA-256 becomes the per-application idempotency key (40-worker section 5):
 * `userId|canonicalJobId|provider|tenant|sourceJobId`. Identical for every attempt of one application.
 */
export function idempotencyKeyInput(
  userId: string,
  canonicalJobId: string,
  provider: ProviderId,
  tenant: string,
  sourceJobId: string,
): string {
  return [userId, canonicalJobId, provider, tenant, sourceJobId].map(escapePart).join('|');
}

/** `jaa-` + the first 40 hex characters of the SHA-256 of `idempotencyKeyInput(...)`. */
export function idempotencyKeyFromHash(sha256Hex: string): string {
  const hex = sha256Hex.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new RangeError('Expected a sha256 hex digest');
  return `${IDEMPOTENCY_KEY_PREFIX}${hex.slice(0, IDEMPOTENCY_KEY_HEX_LENGTH)}`;
}

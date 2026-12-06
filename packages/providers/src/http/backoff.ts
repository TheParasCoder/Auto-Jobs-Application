export interface BackoffPolicy {
  /** First retry waits about this long; each further retry doubles it. */
  baseMs: number;
  /** No single pause is longer than this. A `Retry-After` beyond it ends the retries instead. */
  maxMs: number;
}

export const MAX_RETRY_AFTER_SECONDS = 86_400;

/**
 * `Retry-After` as whole seconds from `now`: delta-seconds or an HTTP date (RFC 9110 section 10.2.3).
 * Null when absent or unreadable. Clamped to one day.
 */
export function parseRetryAfter(header: string | undefined, now: Date): number | null {
  if (header === undefined) return null;
  const value = header.trim();
  if (/^\d{1,9}$/.test(value)) return Math.min(Number(value), MAX_RETRY_AFTER_SECONDS);
  // Only the HTTP-date form: Date.parse alone would also accept bare numbers and partial dates.
  if (!/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return null;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return null;
  return Math.min(Math.max(0, Math.ceil((at - now.getTime()) / 1000)), MAX_RETRY_AFTER_SECONDS);
}

/**
 * The pause before retry number `retryIndex` (0 = first retry): exponential, capped, with jitter in
 * the upper half of the window so that boards that failed together do not retry together.
 */
export function backoffDelayMs(retryIndex: number, policy: BackoffPolicy, random: () => number): number {
  const ceiling = Math.min(policy.maxMs, policy.baseMs * 2 ** Math.min(retryIndex, 30));
  const unit = Math.min(1, Math.max(0, random()));
  return Math.round(ceiling * (0.5 + 0.5 * unit));
}

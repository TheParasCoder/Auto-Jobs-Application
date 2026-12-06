// Fixed-window request counters, in memory, driven by the injected clock (so tests move time instead
// of sleeping). One API process serves all traffic in this deployment; a second instance would need a
// shared store.
import type { Clock, RateLimitRule } from '@jaa/platform';

export interface RateLimitDecision {
  readonly allowed: boolean;
  /** Seconds until the window resets (at least 1 when `allowed` is false). */
  readonly retryAfterSeconds: number;
}

export interface RateLimiter {
  /** Counts one request against `scope`/`key` and says whether it is within the rule. */
  consume(scope: string, key: string, rule: RateLimitRule): RateLimitDecision;
  /** Whether the next `consume` would be allowed, without counting anything. */
  peek(scope: string, key: string, rule: RateLimitRule): RateLimitDecision;
  /** Number of live counters (for tests and diagnostics). */
  size(): number;
  reset(): void;
}

interface Counter {
  count: number;
  resetAt: number;
}

const DEFAULT_MAX_ENTRIES = 20_000;

export function createRateLimiter(clock: Clock, options: { maxEntries?: number } = {}): RateLimiter {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const counters = new Map<string, Counter>();

  // Bounded memory: an attacker cycling through keys must not grow the map without limit.
  function evict(now: number): void {
    for (const [key, counter] of counters) {
      if (counter.resetAt <= now) counters.delete(key);
    }
    for (const key of counters.keys()) {
      if (counters.size <= maxEntries) break;
      counters.delete(key);
    }
  }

  function decision(counter: Counter | undefined, now: number, rule: RateLimitRule, adding: number) {
    const live = counter !== undefined && counter.resetAt > now ? counter : undefined;
    const count = (live?.count ?? 0) + adding;
    const resetAt = live?.resetAt ?? now + rule.windowSeconds * 1000;
    return {
      allowed: count <= rule.max,
      retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
    };
  }

  return {
    consume(scope, key, rule) {
      const now = clock.now().getTime();
      const id = `${scope}\u0000${key}`;
      const existing = counters.get(id);
      const result = decision(existing, now, rule, 1);
      if (existing !== undefined && existing.resetAt > now) {
        existing.count += 1;
      } else {
        // Re-insert so the map stays ordered by window start (oldest first) for eviction.
        counters.delete(id);
        counters.set(id, { count: 1, resetAt: now + rule.windowSeconds * 1000 });
        if (counters.size > maxEntries) evict(now);
      }
      return result;
    },
    peek(scope, key, rule) {
      const now = clock.now().getTime();
      return decision(counters.get(`${scope}\u0000${key}`), now, rule, 1);
    },
    size: () => counters.size,
    reset: () => counters.clear(),
  };
}

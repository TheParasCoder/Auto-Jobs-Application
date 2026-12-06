import { FakeClock } from '@jaa/platform';
import type { Clock } from '@jaa/platform';

/** Waits `ms` milliseconds; resolves early (never rejects) when `signal` aborts. */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** A real timer. The default of every client: politeness towards a provider never depends on the clock. */
export const timerSleep: Sleep = (ms, signal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted === true || ms <= 0) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

/**
 * Resolves at once. For tests only: pass it (or a sleep that advances a test clock) as the `sleep`
 * option. The pause is still accounted for by the rate limiter (see TokenBucket).
 */
export const noWaitSleep: Sleep = () => Promise.resolve();

/**
 * A helper for tests: virtual pauses for the platform's `FakeClock`, a real timer for every other
 * clock. Nothing in this package calls it. The clients wait in real time unless a `sleep` is passed
 * explicitly, so a wrapped, decorated or per-request clock can never switch the rate limit and the
 * retry pauses off (they used to depend on the clock being the `systemClock` object itself).
 */
export function sleepFor(clock: Clock): Sleep {
  return clock instanceof FakeClock ? noWaitSleep : timerSleep;
}

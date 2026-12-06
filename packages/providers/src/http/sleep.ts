import { systemClock } from '@jaa/platform';
import type { Clock } from '@jaa/platform';

/** Waits `ms` milliseconds; resolves early (never rejects) when `signal` aborts. */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** A real timer. */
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

/** Resolves at once. The pause is still accounted for by the rate limiter (see TokenBucket). */
export const noWaitSleep: Sleep = () => Promise.resolve();

/**
 * The sleep that agrees with a clock. The system clock waits in real time. Any other clock is a
 * test clock that is not tied to real time: waiting on the wall clock there would only slow the test
 * (testing rule: never sleep on wall-clock time), so pauses are virtual.
 */
export function sleepFor(clock: Clock): Sleep {
  return clock === systemClock ? timerSleep : noWaitSleep;
}

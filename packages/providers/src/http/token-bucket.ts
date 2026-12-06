import type { Clock } from '@jaa/platform';

import type { Sleep } from './sleep';

export interface RateLimit {
  /** Sustained requests per second. */
  perSecond: number;
  /** Requests that may be sent back to back after an idle period. */
  burst: number;
}

// A function call, so that the compiler does not assume the flag is unchanged across an await.
const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

/**
 * A token bucket: `burst` requests at once, then `perSecond`. Waiters are served first come, first
 * served. Time comes from the injected clock plus the pauses this bucket itself slept, so a clock
 * that stands still while `sleep` returns (a frozen test clock) can never make `take` spin forever.
 */
export class TokenBucket {
  readonly #limit: RateLimit;
  readonly #clock: Clock;
  readonly #sleep: Sleep;
  #tokens: number;
  #last: number;
  #sleptMs = 0;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(limit: RateLimit, clock: Clock, sleep: Sleep) {
    if (!(limit.perSecond > 0) || !Number.isFinite(limit.perSecond)) {
      throw new RangeError('rateLimit.perSecond must be a positive number');
    }
    if (!Number.isInteger(limit.burst) || limit.burst < 1) {
      throw new RangeError('rateLimit.burst must be an integer of at least 1');
    }
    this.#limit = limit;
    this.#clock = clock;
    this.#sleep = sleep;
    this.#tokens = limit.burst;
    this.#last = this.#now();
  }

  /** Resolves true once a token was taken, false when `signal` aborted first (no token is consumed). */
  take(signal?: AbortSignal): Promise<boolean> {
    const turn = this.#tail.then(() => this.#takeNow(signal));
    this.#tail = turn.catch(() => undefined);
    return turn;
  }

  #now(): number {
    return this.#clock.now().getTime() + this.#sleptMs;
  }

  #refill(): void {
    const now = this.#now();
    // A clock that was set back gives no credit and no debt.
    const elapsed = Math.max(0, now - this.#last);
    this.#last = now;
    this.#tokens = Math.min(this.#limit.burst, this.#tokens + (elapsed / 1000) * this.#limit.perSecond);
  }

  async #takeNow(signal?: AbortSignal): Promise<boolean> {
    for (;;) {
      if (isAborted(signal)) return false;
      this.#refill();
      if (this.#tokens >= 1) {
        this.#tokens -= 1;
        return true;
      }
      const waitMs = Math.max(1, Math.ceil(((1 - this.#tokens) / this.#limit.perSecond) * 1000));
      const before = this.#now();
      await this.#sleep(waitMs, signal);
      if (isAborted(signal)) return false;
      const moved = this.#now() - before;
      if (moved < waitMs) this.#sleptMs += waitMs - moved;
    }
  }
}

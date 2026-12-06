/** The only source of "now" in server code, so tests can control time. */
export interface Clock {
  now(): Date;
}

// This file is the one place in server source that may read the wall clock.
export const systemClock: Clock = {
  now: () => new Date(),
};

const DEFAULT_FAKE_START = '2026-01-15T09:00:00.000Z';

/** A clock that only moves when a test tells it to. */
export class FakeClock implements Clock {
  #ms: number;

  constructor(start: Date | string | number = DEFAULT_FAKE_START) {
    this.#ms = toMillis(start);
  }

  now(): Date {
    return new Date(this.#ms);
  }

  set(to: Date | string | number): void {
    this.#ms = toMillis(to);
  }

  /** Moves the clock forward by `ms` milliseconds and returns the new time. */
  advance(ms: number): Date {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError('FakeClock.advance needs a non-negative number');
    this.#ms += ms;
    return this.now();
  }
}

function toMillis(value: Date | string | number): number {
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (Number.isNaN(ms)) throw new RangeError('FakeClock needs a valid date');
  return ms;
}

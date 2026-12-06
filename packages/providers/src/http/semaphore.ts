/** Bounded concurrency: at most `max` holders, the rest wait in arrival order. */
export class Semaphore {
  readonly #max: number;
  #active = 0;
  readonly #waiting: { grant: (acquired: boolean) => void }[] = [];

  constructor(max: number) {
    if (!Number.isInteger(max) || max < 1)
      throw new RangeError('maxConcurrent must be an integer of at least 1');
    this.#max = max;
  }

  /** Resolves true with a slot held, or false when `signal` aborted while waiting. */
  acquire(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted === true) return Promise.resolve(false);
    if (this.#active < this.#max) {
      this.#active += 1;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const waiter = {
        grant: (acquired: boolean): void => {
          signal?.removeEventListener('abort', onAbort);
          resolve(acquired);
        },
      };
      const onAbort = (): void => {
        const index = this.#waiting.indexOf(waiter);
        if (index !== -1) this.#waiting.splice(index, 1);
        waiter.grant(false);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#waiting.push(waiter);
    });
  }

  /** Call exactly once for every `acquire` that resolved true. */
  release(): void {
    const next = this.#waiting.shift();
    // The slot passes straight to the next waiter, so the count of holders does not change.
    if (next !== undefined) next.grant(true);
    else this.#active = Math.max(0, this.#active - 1);
  }

  get active(): number {
    return this.#active;
  }
}

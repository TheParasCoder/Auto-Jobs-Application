import { FakeClock, systemClock } from '@jaa/platform';
import { describe, expect, it } from 'vitest';

import { backoffDelayMs, parseRetryAfter } from './backoff';
import { Semaphore } from './semaphore';
import { noWaitSleep, sleepFor, timerSleep } from './sleep';
import type { Sleep } from './sleep';
import { TokenBucket } from './token-bucket';

function fakeSleep(clock: FakeClock): { sleep: Sleep; sleeps: number[] } {
  const sleeps: number[] = [];
  return {
    sleeps,
    sleep: (ms) => {
      sleeps.push(ms);
      clock.advance(ms);
      return Promise.resolve();
    },
  };
}

describe('TokenBucket', () => {
  it('lets the burst through at once and then spaces requests by the rate', async () => {
    const clock = new FakeClock();
    const { sleep, sleeps } = fakeSleep(clock);
    const bucket = new TokenBucket({ perSecond: 2, burst: 3 }, clock, sleep);
    for (let i = 0; i < 3; i += 1) expect(await bucket.take()).toBe(true);
    expect(sleeps).toEqual([]);
    expect(await bucket.take()).toBe(true);
    expect(await bucket.take()).toBe(true);
    expect(sleeps).toEqual([500, 500]);
  });

  it('refills while idle, but never beyond the burst', async () => {
    const clock = new FakeClock();
    const { sleep, sleeps } = fakeSleep(clock);
    const bucket = new TokenBucket({ perSecond: 1, burst: 2 }, clock, sleep);
    await bucket.take();
    await bucket.take();
    clock.advance(60_000);
    await bucket.take();
    await bucket.take();
    expect(sleeps).toEqual([]);
    await bucket.take();
    expect(sleeps).toEqual([1000]);
  });

  it('serves waiters in arrival order', async () => {
    const clock = new FakeClock();
    const { sleep } = fakeSleep(clock);
    const bucket = new TokenBucket({ perSecond: 1, burst: 1 }, clock, sleep);
    const order: number[] = [];
    await Promise.all([1, 2, 3, 4].map((n) => bucket.take().then(() => order.push(n))));
    expect(order).toEqual([1, 2, 3, 4]);
  });

  it('does not spin when the clock stands still while sleep returns', async () => {
    const clock = new FakeClock();
    let sleeps = 0;
    const bucket = new TokenBucket({ perSecond: 5, burst: 1 }, clock, () => {
      sleeps += 1;
      return Promise.resolve();
    });
    for (let i = 0; i < 20; i += 1) expect(await bucket.take()).toBe(true);
    // One pause per request after the burst: the pause itself is credited as elapsed time.
    expect(sleeps).toBe(19);
  });

  it('gives no credit when the clock is set back', async () => {
    const clock = new FakeClock('2026-12-06T10:00:00.000Z');
    const { sleep, sleeps } = fakeSleep(clock);
    const bucket = new TokenBucket({ perSecond: 1, burst: 1 }, clock, sleep);
    await bucket.take();
    clock.set('2026-12-06T09:00:00.000Z');
    await bucket.take();
    expect(sleeps).toEqual([1000]);
  });

  it('returns false without taking a token when aborted', async () => {
    const clock = new FakeClock();
    const controller = new AbortController();
    const bucket = new TokenBucket({ perSecond: 1, burst: 1 }, clock, (_ms, signal) => {
      controller.abort();
      return timerSleep(10_000, signal);
    });
    await bucket.take();
    expect(await bucket.take(controller.signal)).toBe(false);
    expect(await bucket.take(AbortSignal.abort())).toBe(false);
  });

  it('rejects unusable limits', () => {
    const clock = new FakeClock();
    expect(() => new TokenBucket({ perSecond: 0, burst: 1 }, clock, noWaitSleep)).toThrow(RangeError);
    expect(() => new TokenBucket({ perSecond: 1, burst: 0 }, clock, noWaitSleep)).toThrow(RangeError);
    expect(() => new TokenBucket({ perSecond: Number.NaN, burst: 1 }, clock, noWaitSleep)).toThrow(
      RangeError,
    );
  });
});

describe('Semaphore', () => {
  it('never lets more than max holders in and hands slots over in order', async () => {
    const slots = new Semaphore(2);
    expect(await slots.acquire()).toBe(true);
    expect(await slots.acquire()).toBe(true);
    const order: string[] = [];
    const third = slots.acquire().then((ok) => order.push(`third:${String(ok)}`));
    const fourth = slots.acquire().then((ok) => order.push(`fourth:${String(ok)}`));
    expect(slots.active).toBe(2);
    slots.release();
    await third;
    expect(slots.active).toBe(2);
    slots.release();
    await fourth;
    expect(order).toEqual(['third:true', 'fourth:true']);
    slots.release();
    slots.release();
    expect(slots.active).toBe(0);
  });

  it('drops a waiter whose signal aborts', async () => {
    const slots = new Semaphore(1);
    await slots.acquire();
    const controller = new AbortController();
    const waiting = slots.acquire(controller.signal);
    controller.abort();
    expect(await waiting).toBe(false);
    slots.release();
    expect(slots.active).toBe(0);
    expect(await slots.acquire(AbortSignal.abort())).toBe(false);
  });

  it('rejects an unusable size', () => {
    expect(() => new Semaphore(0)).toThrow(RangeError);
    expect(() => new Semaphore(1.5)).toThrow(RangeError);
  });
});

describe('parseRetryAfter', () => {
  const now = new Date('2026-12-06T10:00:00.000Z');
  it.each([
    [undefined, null],
    ['', null],
    ['7', 7],
    [' 120 ', 120],
    ['0', 0],
    ['-5', null],
    ['1.5', null],
    ['soon', null],
    ['999999999', 86_400],
    ['Sun, 06 Dec 2026 10:00:30 GMT', 30],
    ['Sun, 06 Dec 2026 09:00:00 GMT', 0],
    ['Mon, 07 Dec 2026 23:00:00 GMT', 86_400],
    ['2026-12-06T10:00:30Z', null],
  ])('reads %j as %j', (header, expected) => {
    expect(parseRetryAfter(header, now)).toBe(expected);
  });
});

describe('backoffDelayMs', () => {
  const policy = { baseMs: 500, maxMs: 8_000 };
  it('doubles per retry, stays inside the jitter window and never exceeds the cap', () => {
    expect(backoffDelayMs(0, policy, () => 0)).toBe(250);
    expect(backoffDelayMs(0, policy, () => 1)).toBe(500);
    expect(backoffDelayMs(1, policy, () => 0)).toBe(500);
    expect(backoffDelayMs(2, policy, () => 0.5)).toBe(1500);
    expect(backoffDelayMs(4, policy, () => 0.999)).toBeLessThanOrEqual(8_000);
    expect(backoffDelayMs(50, policy, () => 1)).toBe(8_000);
    expect(backoffDelayMs(3, policy, () => 7)).toBe(4_000);
    expect(backoffDelayMs(3, policy, () => -7)).toBe(2_000);
  });
});

describe('sleepFor', () => {
  it('makes pauses virtual only for the test clock; every other clock waits in real time', async () => {
    expect(sleepFor(systemClock)).toBe(timerSleep);
    expect(sleepFor(new FakeClock())).toBe(noWaitSleep);
    // Not the `systemClock` object, but a clock like any other: wrapped, decorated, built per call.
    expect(sleepFor({ now: () => new Date() })).toBe(timerSleep);
    expect(sleepFor({ ...systemClock })).toBe(timerSleep);
    await noWaitSleep(60_000);
  });

  it('timerSleep really waits', async () => {
    const startedAt = performance.now();
    await timerSleep(40);
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(30);
  });

  it('timerSleep resolves early on abort and at once for a spent signal', async () => {
    const controller = new AbortController();
    const pending = timerSleep(60_000, controller.signal);
    controller.abort();
    await pending;
    await timerSleep(60_000, AbortSignal.abort());
    await timerSleep(0);
  });
});

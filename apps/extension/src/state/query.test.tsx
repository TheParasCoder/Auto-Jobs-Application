// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api-client';
import { clearQueryCache, invalidateQueries, setQueryData, useMutation, useQuery } from './query';

afterEach(() => {
  clearQueryCache();
  vi.useRealTimers();
});

describe('useQuery', () => {
  it('loads once for several components that ask for the same key', async () => {
    const fetcher = vi.fn(async () => 'value');
    const first = renderHook(() => useQuery('shared', fetcher));
    const second = renderHook(() => useQuery('shared', fetcher));

    expect(first.result.current.isLoading).toBe(true);
    await waitFor(() => expect(first.result.current.data).toBe('value'));
    expect(second.result.current.data).toBe('value');
    expect(second.result.current.status).toBe('success');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('stays idle while disabled or without a key', () => {
    const fetcher = vi.fn(async () => 'value');
    const disabled = renderHook(() => useQuery('off', fetcher, { enabled: false }));
    const keyless = renderHook(() => useQuery(null, fetcher));
    expect(disabled.result.current).toMatchObject({ status: 'idle', isLoading: false });
    expect(keyless.result.current).toMatchObject({ status: 'idle', isLoading: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps showing loaded data when a refetch fails', async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockResolvedValueOnce('loaded');
    const { result } = renderHook(() => useQuery('fragile', fetcher));
    await waitFor(() => expect(result.current.data).toBe('loaded'));

    fetcher.mockRejectedValueOnce(new Error('offline'));
    act(() => result.current.refetch());
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));

    expect(result.current.data).toBe('loaded');
    expect(result.current.status).toBe('success');
  });

  it('reports an error when nothing could be loaded, and recovers on retry', async () => {
    const fetcher = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('nope'))
      .mockResolvedValueOnce('ok');
    const { result } = renderHook(() => useQuery('retry', fetcher));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.isLoading).toBe(false);

    act(() => result.current.refetch());
    await waitFor(() => expect(result.current.data).toBe('ok'));
    expect(result.current.error).toBeUndefined();
  });

  it('polls while the interval function asks for it, and only while visible and online', async () => {
    vi.useFakeTimers();
    let count = 0;
    const fetcher = vi.fn(async () => (count += 1));
    const { result } = renderHook(() =>
      useQuery('poll', fetcher, { pollMs: (data) => (data !== undefined && data >= 3 ? false : 1000) }),
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.data).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(result.current.data).toBe(2);

    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(result.current.data).toBe(2);
    online.mockReturnValue(true);

    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(result.current.data).toBe(3);
    // The run is finished: polling stops.
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('refetches mounted queries on invalidation and accepts data pushed into the cache', async () => {
    let value = 'a';
    const fetcher = vi.fn(async () => value);
    const { result } = renderHook(() => useQuery('things:1', fetcher));
    await waitFor(() => expect(result.current.data).toBe('a'));

    value = 'b';
    act(() => invalidateQueries('things:'));
    await waitFor(() => expect(result.current.data).toBe('b'));

    act(() => setQueryData('things:1', 'pushed'));
    expect(result.current.data).toBe('pushed');
  });

  it('drops everything, including answers still in flight, when the cache is cleared', async () => {
    let resolve: (value: string) => void = () => undefined;
    const fetcher = vi.fn(() => new Promise<string>((done) => (resolve = done)));
    const { result } = renderHook(() => useQuery('private', fetcher));
    await waitFor(() => expect(result.current.isFetching).toBe(true));

    act(() => clearQueryCache());
    await act(async () => {
      resolve('data of the previous user');
      await Promise.resolve();
    });

    expect(result.current.data).toBeUndefined();
    expect(result.current.status).toBe('idle');
  });
});

describe('useMutation', () => {
  it('never rejects, exposes the error and invalidates on success', async () => {
    const listFetcher = vi.fn(async () => 'list');
    const list = renderHook(() => useQuery('items:', listFetcher));
    await waitFor(() => expect(list.result.current.data).toBe('list'));

    const action = vi.fn<(input: number) => Promise<number>>().mockRejectedValueOnce(new Error('refused'));
    const { result } = renderHook(() => useMutation(action, { invalidate: ['items:'] }));

    let outcome = await act(() => result.current.run(1));
    expect(outcome).toMatchObject({ ok: false });
    expect(result.current.error).toBeInstanceOf(Error);
    expect(listFetcher).toHaveBeenCalledTimes(1);

    action.mockResolvedValueOnce(42);
    outcome = await act(() => result.current.run(2));
    expect(outcome).toEqual({ ok: true, data: 42 });
    expect(result.current.error).toBeUndefined();
    await waitFor(() => expect(listFetcher).toHaveBeenCalledTimes(2));
  });
});

describe('writes during a load', () => {
  const deferred = <T,>(): {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (e: unknown) => void;
  } => {
    let resolve: (value: T) => void = () => undefined;
    let reject: (error: unknown) => void = () => undefined;
    const promise = new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  };

  it('keeps the answer of a mutation when an older load finishes after it', async () => {
    const first = deferred<string>();
    const fetcher = vi.fn<() => Promise<string>>().mockResolvedValueOnce('active');
    const { result } = renderHook(() => useQuery('run', fetcher));
    await waitFor(() => expect(result.current.data).toBe('active'));

    // A poll leaves, the candidate presses Stop, the poll comes back with what it saw before.
    fetcher.mockReturnValueOnce(first.promise);
    act(() => result.current.refetch());
    expect(result.current.isFetching).toBe(true);
    act(() => setQueryData('run', 'stopping'));
    await act(async () => {
      first.resolve('active');
      await first.promise;
    });

    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.data).toBe('stopping');
    expect(result.current.error).toBeUndefined();
  });

  it('does not let a failed older load mark fresh data as failed', async () => {
    const first = deferred<string>();
    const fetcher = vi.fn<() => Promise<string>>().mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useQuery('run-2', fetcher));
    await waitFor(() => expect(result.current.isFetching).toBe(true));

    act(() => setQueryData('run-2', 'paused'));
    await act(async () => {
      first.reject(new Error('timeout'));
      await first.promise.catch(() => undefined);
    });

    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current).toMatchObject({ data: 'paused', status: 'success', error: undefined });
  });

  it('loads again when an invalidation arrives while a load is on its way', async () => {
    const first = deferred<string>();
    const fetcher = vi.fn<() => Promise<string>>().mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useQuery('answers:', fetcher));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    // The write happened after the first load read the list: its answer is already out of date.
    fetcher.mockResolvedValueOnce('after the write');
    act(() => invalidateQueries('answers:'));
    await act(async () => {
      first.resolve('before the write');
      await first.promise;
    });

    await waitFor(() => expect(result.current.data).toBe('after the write'));
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.current.isFetching).toBe(false);
  });
});

describe('coming back online', () => {
  const networkFailure = (): ApiError =>
    new ApiError({
      code: 'network_error',
      message: 'Could not reach the server.',
      status: 0,
      kind: 'network',
    });

  it('retries a query that is not polled and failed for lack of a connection', async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce(networkFailure());
    const { result } = renderHook(() => useQuery('offline-first', fetcher));
    await waitFor(() => expect(result.current.status).toBe('error'));

    fetcher.mockResolvedValueOnce('loaded');
    act(() => void window.dispatchEvent(new Event('online')));

    await waitFor(() => expect(result.current.data).toBe('loaded'));
    expect(result.current.error).toBeUndefined();
  });

  it('leaves a query alone that loaded, or that the server refused', async () => {
    const good = vi.fn(async () => 'value');
    const refused = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(
        new ApiError({ code: 'not_found', message: 'Not found.', status: 404, kind: 'api' }),
      );
    const first = renderHook(() => useQuery('fine', good));
    const second = renderHook(() => useQuery('refused', refused));
    await waitFor(() => expect(first.result.current.data).toBe('value'));
    await waitFor(() => expect(second.result.current.status).toBe('error'));

    act(() => void window.dispatchEvent(new Event('online')));
    await act(() => Promise.resolve());

    expect(good).toHaveBeenCalledTimes(1);
    expect(refused).toHaveBeenCalledTimes(1);
  });
});

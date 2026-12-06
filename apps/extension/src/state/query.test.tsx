// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

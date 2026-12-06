// A very small server-state cache: one entry per key, shared by every component that asks for the key,
// with in-flight de-duplication, invalidation and polling. The API is the system of record, so entries
// are refetched on mount and data that is already loaded stays visible while (and if) a refetch fails.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isNetworkFailure } from '../lib/api-client';

export type QueryStatus = 'idle' | 'loading' | 'success' | 'error';

export interface QuerySnapshot<T> {
  data: T | undefined;
  /** The error of the latest attempt; `data` may still hold the last good answer. */
  error: unknown;
  status: QueryStatus;
  isFetching: boolean;
  /** epoch ms of the last successful load, 0 if none */
  updatedAt: number;
}

export interface QueryResult<T> extends QuerySnapshot<T> {
  /** First load in progress and nothing to show yet. */
  isLoading: boolean;
  refetch: () => void;
}

export type Fetcher<T> = (signal: AbortSignal) => Promise<T>;

export interface QueryOptions<T> {
  /** false: do not fetch (the query stays idle). Default true. */
  enabled?: boolean;
  /**
   * Poll interval in ms, or a function of the current data (return false to stop, e.g. when a search
   * run is finished). Polling runs only while the panel is visible and the browser is online.
   */
  pollMs?: number | false | ((data: T | undefined) => number | false);
  /** Data younger than this is not refetched on mount. Default 0. */
  staleMs?: number;
}

interface Entry {
  snapshot: QuerySnapshot<unknown>;
  promise: Promise<void> | null;
  controller: AbortController | null;
  fetcher: Fetcher<unknown> | null;
  listeners: Set<() => void>;
  /** Bumped by clearQueryCache so answers to loads started before it are dropped. */
  generation: number;
  /**
   * Bumped by every write from outside a load (`setQueryData`, `invalidateQueries`). A load that
   * started under an older count read the server before that write, so its answer is dropped.
   */
  writes: number;
  /** An invalidation arrived while a load was on its way: load once more when that one is back. */
  reloadWanted: boolean;
}

const IDLE: QuerySnapshot<unknown> = {
  data: undefined,
  error: undefined,
  status: 'idle',
  isFetching: false,
  updatedAt: 0,
};

const cache = new Map<string, Entry>();

function entryFor(key: string): Entry {
  let entry = cache.get(key);
  if (entry === undefined) {
    entry = {
      snapshot: IDLE,
      promise: null,
      controller: null,
      fetcher: null,
      listeners: new Set(),
      generation: 0,
      writes: 0,
      reloadWanted: false,
    };
    cache.set(key, entry);
  }
  return entry;
}

function publish(entry: Entry, patch: Partial<QuerySnapshot<unknown>>): void {
  entry.snapshot = { ...entry.snapshot, ...patch };
  for (const listener of [...entry.listeners]) listener();
}

/**
 * Loads `key` (or joins the load already in flight). Never rejects: failures land in the snapshot.
 * An answer is only as new as the moment its request left: when the cache was written in the meantime
 * (a mutation stored its answer, or something was invalidated) the answer is not shown, and after an
 * invalidation the key is loaded once more.
 */
export function fetchQuery<T>(key: string, fetcher: Fetcher<T>): Promise<void> {
  const entry = entryFor(key);
  entry.fetcher = fetcher;
  if (entry.promise !== null) return entry.promise;

  const generation = entry.generation;
  const run = async (): Promise<void> => {
    for (;;) {
      const current = entry.fetcher;
      if (current === null) return;
      const controller = new AbortController();
      const writes = entry.writes;
      entry.controller = controller;
      entry.reloadWanted = false;
      publish(entry, {
        isFetching: true,
        status: entry.snapshot.data === undefined ? 'loading' : entry.snapshot.status,
      });

      let outcome: { ok: true; data: unknown } | { ok: false; error: unknown };
      try {
        outcome = { ok: true, data: await current(controller.signal) };
      } catch (error) {
        outcome = { ok: false, error };
      }
      // The cache was cleared (sign-out) while this was in flight: the answer belongs to nobody.
      if (entry.generation !== generation) return;

      if (entry.writes === writes) {
        publish(
          entry,
          outcome.ok
            ? {
                data: outcome.data,
                error: undefined,
                status: 'success',
                isFetching: false,
                updatedAt: Date.now(),
              }
            : {
                error: outcome.error,
                status: entry.snapshot.data === undefined ? 'error' : 'success',
                isFetching: false,
              },
        );
        return;
      }
      // Written while the request was away. After an invalidation somebody on screen still needs a
      // newer answer; otherwise what the write stored stands.
      if (entry.reloadWanted && entry.listeners.size > 0) continue;
      publish(entry, { isFetching: false });
      return;
    }
  };

  const promise = run().finally(() => {
    if (entry.promise === promise) {
      entry.promise = null;
      entry.controller = null;
    }
  });
  entry.promise = promise;
  return promise;
}

/** Refetches every mounted query whose key starts with `prefix` (all of them without one). */
export function invalidateQueries(prefix = ''): void {
  for (const [key, entry] of cache) {
    if (!key.startsWith(prefix)) continue;
    entry.snapshot = { ...entry.snapshot, updatedAt: 0 };
    if (entry.promise !== null) {
      // The load on its way may have read the server before the change: its answer is not enough.
      entry.writes += 1;
      entry.reloadWanted = true;
    } else if (entry.listeners.size > 0 && entry.fetcher !== null) {
      void fetchQuery(key, entry.fetcher);
    }
  }
}

/** Puts a server answer (for example the result of a mutation) straight into the cache. */
export function setQueryData<T>(key: string, data: T): void {
  const entry = entryFor(key);
  entry.writes += 1;
  publish(entry, { data, error: undefined, status: 'success', updatedAt: Date.now() });
}

/**
 * Forgets every entry whose key starts with `prefix`, aborting loads in flight. For answers that must
 * never be shown from an earlier visit (the Auto Apply consent preview).
 */
export function removeQueries(prefix: string): void {
  for (const [key, entry] of [...cache]) {
    if (key.startsWith(prefix)) discard(key, entry);
  }
}

export function getQueryData<T>(key: string): T | undefined {
  return cache.get(key)?.snapshot.data as T | undefined;
}

/** Drops everything, aborting loads in flight. Called when the signed-in user changes or signs out. */
export function clearQueryCache(): void {
  for (const [key, entry] of [...cache]) discard(key, entry);
}

function discard(key: string, entry: Entry): void {
  entry.generation += 1;
  entry.controller?.abort();
  entry.controller = null;
  entry.promise = null;
  entry.fetcher = null;
  entry.reloadWanted = false;
  // Mounted components keep their subscription to the (now empty) entry.
  if (entry.listeners.size === 0) cache.delete(key);
  publish(entry, IDLE);
}

const noopSubscribe = (): (() => void) => () => undefined;
const idleSnapshot = (): QuerySnapshot<unknown> => IDLE;

export function useQuery<T>(
  key: string | null,
  fetcher: Fetcher<T>,
  options: QueryOptions<T> = {},
): QueryResult<T> {
  const { enabled = true, pollMs = false, staleMs = 0 } = options;
  const active = key !== null && enabled;

  // The latest fetcher without making every render a new subscription.
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });
  const load = useCallback((): void => {
    if (key !== null) void fetchQuery<T>(key, (signal) => fetcherRef.current(signal));
  }, [key]);

  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      if (key === null) return noopSubscribe();
      const entry = entryFor(key);
      entry.listeners.add(listener);
      // The data stays cached after the last unsubscribe, for a quick remount.
      return () => void entry.listeners.delete(listener);
    },
    [key],
  );
  const getSnapshot = useCallback(
    (): QuerySnapshot<unknown> => (key === null ? IDLE : (cache.get(key)?.snapshot ?? IDLE)),
    [key],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, idleSnapshot) as QuerySnapshot<T>;

  useEffect(() => {
    if (!active) return;
    const current = cache.get(key)?.snapshot ?? IDLE;
    const fresh = current.updatedAt > 0 && Date.now() - current.updatedAt < staleMs;
    if (!fresh) load();
  }, [active, key, staleMs, load]);

  // Back online: a screen that could not load (or reload) for lack of a connection tries again by
  // itself. Errors the server answered with are left alone: asking again would not change them.
  useEffect(() => {
    if (!active) return undefined;
    const retry = (): void => {
      if (isNetworkFailure(cache.get(key)?.snapshot.error)) load();
    };
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [active, key, load]);

  const interval = typeof pollMs === 'function' ? pollMs(snapshot.data) : pollMs;
  useEffect(() => {
    if (!active || interval === false || interval <= 0) return undefined;
    const tick = (): void => {
      if (document.visibilityState === 'visible' && navigator.onLine) load();
    };
    const timer = setInterval(tick, interval);
    // Coming back to the panel or back online: catch up at once instead of waiting a full interval.
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('online', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('online', tick);
    };
  }, [active, interval, load]);

  return {
    ...snapshot,
    isLoading: active && snapshot.data === undefined && snapshot.status !== 'error',
    refetch: load,
  };
}

export type MutationResult<O> = { ok: true; data: O } | { ok: false; error: unknown };

export interface Mutation<I, O> {
  /** Never rejects: check `ok`. Safe to call as `void run(input)` from an event handler. */
  run: (input: I) => Promise<MutationResult<O>>;
  isPending: boolean;
  error: unknown;
  reset: () => void;
}

export interface MutationOptions<I, O> {
  onSuccess?: (data: O, input: I) => void;
  /** Key prefixes to refetch after success. */
  invalidate?: readonly string[];
}

export function useMutation<I, O>(
  action: (input: I) => Promise<O>,
  options: MutationOptions<I, O> = {},
): Mutation<I, O> {
  const [state, setState] = useState<{ isPending: boolean; error: unknown }>({
    isPending: false,
    error: undefined,
  });
  const latest = useRef({ action, options });
  useEffect(() => {
    latest.current = { action, options };
  });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async (input: I): Promise<MutationResult<O>> => {
    setState({ isPending: true, error: undefined });
    try {
      const data = await latest.current.action(input);
      for (const prefix of latest.current.options.invalidate ?? []) invalidateQueries(prefix);
      if (mounted.current) setState({ isPending: false, error: undefined });
      latest.current.options.onSuccess?.(data, input);
      return { ok: true, data };
    } catch (error) {
      if (mounted.current) setState({ isPending: false, error });
      return { ok: false, error };
    }
  }, []);
  const reset = useCallback(() => setState({ isPending: false, error: undefined }), []);

  return { run, isPending: state.isPending, error: state.error, reset };
}

// The live event feed of one Auto Apply run, read by cursor (`?after=<seq>`). It polls only while the
// panel is visible and the browser is online; after the run has ended it catches up once and stops.
import { useEffect, useRef, useState } from 'react';
import type { RunEvent } from '@jaa/contracts';
import { api, isApiError } from '../../lib/api-client';
import { EVENT_PAGE_SIZE } from './cache';

export const RUN_EVENTS_POLL_MS = 2500;
/** Events kept on screen; older ones stay on the server. */
const MAX_EVENTS_SHOWN = 300;

export interface RunEventsBatch {
  events: readonly RunEvent[];
  /** True for the backlog read when the view opens (not news, so it is not announced). */
  initial: boolean;
}

export interface RunEvents {
  /** Oldest first, without duplicates. */
  events: readonly RunEvent[];
  error: unknown;
  /** False until the first read has finished. */
  loaded: boolean;
}

export function useRunEvents(
  runId: string,
  live: boolean,
  onBatch: (batch: RunEventsBatch) => void,
): RunEvents {
  const [state, setState] = useState<RunEvents>({ events: [], error: undefined, loaded: false });
  const cursor = useRef({ after: 0, loaded: false });
  const onBatchRef = useRef(onBatch);
  useEffect(() => {
    onBatchRef.current = onBatch;
  });

  useEffect(() => {
    let cancelled = false;
    let reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();

    const read = async (): Promise<void> => {
      let more = true;
      while (more && !cancelled) {
        const page = await api.call('autoRunEvents', {
          params: { runId },
          query: { after: cursor.current.after, limit: EVENT_PAGE_SIZE },
          signal: controller.signal,
        });
        if (cancelled) return;
        const fresh = page.items.filter((event) => event.seq > cursor.current.after);
        cursor.current.after = Math.max(
          cursor.current.after,
          page.nextAfter,
          ...fresh.map((event) => event.seq),
        );
        if (fresh.length > 0) {
          setState((current) => ({
            ...current,
            events: [...current.events, ...fresh].slice(-MAX_EVENTS_SHOWN),
          }));
          onBatchRef.current({ events: fresh, initial: !cursor.current.loaded });
        }
        more = page.items.length >= EVENT_PAGE_SIZE;
      }
    };

    const tick = (): void => {
      if (cancelled || reading) return;
      clearTimeout(timer);
      const schedule = (): void => {
        if (!cancelled && live) timer = setTimeout(tick, RUN_EVENTS_POLL_MS);
      };
      if (document.visibilityState !== 'visible' || !navigator.onLine) {
        schedule();
        return;
      }
      reading = true;
      read()
        .then(
          () => {
            if (cancelled) return;
            cursor.current.loaded = true;
            setState((current) => ({ ...current, error: undefined, loaded: true }));
          },
          (error: unknown) => {
            if (cancelled || isApiError(error, 'aborted')) return;
            setState((current) => ({ ...current, error }));
          },
        )
        .finally(() => {
          reading = false;
          schedule();
        });
    };

    tick();
    // Back in view or back online: catch up at once.
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('online', tick);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('online', tick);
    };
  }, [runId, live]);

  return state;
}

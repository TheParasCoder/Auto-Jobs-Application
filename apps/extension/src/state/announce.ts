// Status announcements for assistive technology ("Search finished", "Application submitted",
// "Run paused"). `announce()` can be called from anywhere; <LiveRegion /> in the app shell speaks it.
import { useSyncExternalStore } from 'react';

export interface Announcement {
  /** Increases with every call, so the same text can be announced twice in a row. */
  id: number;
  message: string;
}

let current: Announcement = { id: 0, message: '' };
const listeners = new Set<() => void>();

export function announce(message: string): void {
  current = { id: current.id + 1, message };
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const getSnapshot = (): Announcement => current;

export function useAnnouncement(): Announcement {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

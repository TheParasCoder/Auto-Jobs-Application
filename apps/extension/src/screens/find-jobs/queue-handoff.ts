// The hand-over from Find Jobs to the Review Queue: "Manual Apply" creates the application, stores its
// id here and switches the tab with `useShell().navigate('review-queue')`. The Review Queue screen
// takes the id when it mounts and opens that item.
//
// In memory only on purpose: an application id is not a UI preference, and a stale hand-over must
// not survive closing the panel.

let pending: string | null = null;
const listeners = new Set<(applicationId: string) => void>();

/** Ask the Review Queue to open this application. Call it just before navigating there. */
export function requestQueueFocus(applicationId: string): void {
  pending = applicationId;
  for (const listener of [...listeners]) listener(applicationId);
}

/** The application to open, once: a second call returns null. */
export function takeQueueFocus(): string | null {
  const applicationId = pending;
  pending = null;
  return applicationId;
}

/** Look without taking (for tests and for a screen that wants to check before it is ready). */
export function peekQueueFocus(): string | null {
  return pending;
}

/** For a Review Queue that is already mounted when the request arrives. @returns unsubscribe */
export function onQueueFocusRequest(listener: (applicationId: string) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

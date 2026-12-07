// One-shot requests from one screen to the screen it navigates to ("open the guided mode",
// "show the Auto apply permission"). The asking screen calls `requestIntent` just before
// `navigate(...)`; the screen that opens takes it once. Listeners cover a screen that is already open.
export type Intent = 'guided' | 'auto-apply-consent' | 'show-latest-search';

const pending = new Set<Intent>();
const listeners = new Set<(intent: Intent) => void>();

export function requestIntent(intent: Intent): void {
  pending.add(intent);
  for (const listener of listeners) listener(intent);
}

/** True once per request: the request is used up. */
export function takeIntent(intent: Intent): boolean {
  return pending.delete(intent);
}

export function peekIntent(intent: Intent): boolean {
  return pending.has(intent);
}

/** @returns unsubscribe */
export function onIntent(listener: (intent: Intent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tests only: forget every request. */
export function clearIntents(): void {
  pending.clear();
}

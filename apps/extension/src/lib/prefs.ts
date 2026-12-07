// Lightweight, non-sensitive UI preferences in chrome.storage.local. Never put tokens, profile data,
// answers or anything from a CV here: this area survives browser restarts.
import { onStorageChange, storageGet, storageSet } from './chrome';

export interface Prefs {
  /** id of the screen that was open last */
  lastTab: string | null;
  lastSearchRunId: string | null;
  /** The search the candidate cleared with "Reset" on Jobs: its results stay hidden. */
  hiddenSearchRunId: string | null;
  dismissedHints: string[];
}

export const PREFS_KEY = 'jaa.prefs';
export const DEFAULT_PREFS: Prefs = {
  lastTab: null,
  lastSearchRunId: null,
  hiddenSearchRunId: null,
  dismissedHints: [],
};

const MAX_HINTS = 100;
const shortString = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= 100 ? value : null;

export function parsePrefs(value: unknown): Prefs {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ...DEFAULT_PREFS };
  const record = value as Record<string, unknown>;
  const hints = Array.isArray(record.dismissedHints)
    ? (record.dismissedHints as unknown[]).flatMap((hint) => shortString(hint) ?? [])
    : [];
  return {
    lastTab: shortString(record.lastTab),
    lastSearchRunId: shortString(record.lastSearchRunId),
    hiddenSearchRunId: shortString(record.hiddenSearchRunId),
    dismissedHints: [...new Set(hints)].slice(0, MAX_HINTS),
  };
}

export async function readPrefs(): Promise<Prefs> {
  return parsePrefs(await storageGet('local', PREFS_KEY));
}

export async function updatePrefs(patch: Partial<Prefs>): Promise<Prefs> {
  const next = parsePrefs({ ...(await readPrefs()), ...patch });
  await storageSet('local', PREFS_KEY, next);
  return next;
}

export async function dismissHint(id: string): Promise<Prefs> {
  const current = await readPrefs();
  return updatePrefs({ dismissedHints: [...current.dismissedHints, id] });
}

/** @returns unsubscribe */
export function onPrefsChange(listener: (prefs: Prefs) => void): () => void {
  return onStorageChange('local', (changes) => {
    const change = changes[PREFS_KEY];
    if (change !== undefined) listener(parsePrefs(change.newValue));
  });
}

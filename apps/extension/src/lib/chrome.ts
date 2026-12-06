// Thin wrappers over the chrome.* calls this extension uses. Everything else goes through these, so the
// permission surface is visible in one file and tests replace one global (test/chrome-mock.ts).
// Chrome 116 is the floor: only promise-returning calls that exist there.

export type StorageAreaName = 'session' | 'local';
export type StorageChanges = Record<string, { oldValue?: unknown; newValue?: unknown }>;

const area = (name: StorageAreaName): chrome.storage.StorageArea =>
  name === 'session' ? chrome.storage.session : chrome.storage.local;

export async function storageGet(name: StorageAreaName, key: string): Promise<unknown> {
  const items: Record<string, unknown> = await area(name).get(key);
  return items[key];
}

export async function storageSet(name: StorageAreaName, key: string, value: unknown): Promise<void> {
  await area(name).set({ [key]: value });
}

export async function storageRemove(name: StorageAreaName, keys: string | string[]): Promise<void> {
  await area(name).remove(keys);
}

/** @returns unsubscribe */
export function onStorageChange(
  name: StorageAreaName,
  listener: (changes: StorageChanges) => void,
): () => void {
  const event = area(name).onChanged;
  event.addListener(listener);
  return () => event.removeListener(listener);
}

/** `https://<extension id>.chromiumapp.org/auth`: the only redirect the API will send a handoff code to. */
export function authRedirectUrl(): string {
  return chrome.identity.getRedirectURL('auth');
}

/** Opens the interactive sign-in window; resolves with the final redirect URL. */
export function launchAuthFlow(url: string): Promise<string | undefined> {
  return chrome.identity.launchWebAuthFlow({ url, interactive: true });
}

/** Needs no permission. Call only from a click handler, after the URL passed the navigation guard. */
export async function openTab(url: string): Promise<void> {
  await chrome.tabs.create({ url, active: true });
}

export async function openPanelOnActionClick(): Promise<void> {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}

/** storage.session must stay invisible to anything but extension pages and the worker. */
export async function restrictSessionStorage(): Promise<void> {
  await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
}

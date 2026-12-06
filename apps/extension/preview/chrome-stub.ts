// Dev-only: an in-memory stand-in for the chrome.* calls the panel makes, so the real App can run in
// an ordinary browser tab for visual checks. Never part of an extension build.
type Changes = Record<string, { oldValue?: unknown; newValue?: unknown }>;
type Listener = (changes: Changes, areaName?: string) => void;

function event<L extends (...args: never[]) => void>() {
  const listeners = new Set<L>();
  return {
    addListener: (listener: L): void => void listeners.add(listener),
    removeListener: (listener: L): void => void listeners.delete(listener),
    hasListener: (listener: L): boolean => listeners.has(listener),
    emit: (...args: Parameters<L>): void => listeners.forEach((listener) => listener(...args)),
  };
}

function storageArea(name: string, global: ReturnType<typeof event<Listener>>) {
  const data = new Map<string, string>();
  const onChanged = event<Listener>();
  const publish = (changes: Changes): void => {
    if (Object.keys(changes).length === 0) return;
    queueMicrotask(() => {
      onChanged.emit(changes);
      global.emit(changes, name);
    });
  };
  const read = (key: string): unknown => {
    const json = data.get(key);
    return json === undefined ? undefined : (JSON.parse(json) as unknown);
  };
  return {
    onChanged,
    async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
      const wanted = keys === undefined || keys === null ? [...data.keys()] : [keys].flat();
      return Object.fromEntries(wanted.filter((key) => data.has(key)).map((key) => [key, read(key)]));
    },
    async set(items: Record<string, unknown>): Promise<void> {
      const changes: Changes = {};
      for (const [key, value] of Object.entries(items)) {
        const json = JSON.stringify(value);
        if (data.get(key) === json) continue;
        changes[key] = { oldValue: read(key), newValue: value };
        data.set(key, json);
      }
      publish(changes);
    },
    async remove(keys: string | string[]): Promise<void> {
      const changes: Changes = {};
      for (const key of [keys].flat()) {
        if (!data.has(key)) continue;
        changes[key] = { oldValue: read(key) };
        data.delete(key);
      }
      publish(changes);
    },
    async clear(): Promise<void> {
      await this.remove([...data.keys()]);
    },
    async setAccessLevel(): Promise<void> {},
  };
}

export function installChromeStub(): void {
  const global = event<Listener>();
  const id = 'previewpreviewpreviewpreviewprev';
  const chromeStub = {
    runtime: { id, getURL: (path: string): string => `/${path.replace(/^\//, '')}` },
    storage: {
      session: storageArea('session', global),
      local: storageArea('local', global),
      onChanged: global,
    },
    identity: {
      getRedirectURL: (path = ''): string => `https://${id}.chromiumapp.org/${path}`,
      // The preview has no sign-in window: report "cancelled".
      launchWebAuthFlow: async (): Promise<string | undefined> => {
        throw new Error('The user did not approve access.');
      },
    },
    tabs: {
      create: async (properties: { url?: string }): Promise<object> => {
        console.warn('[preview] would open a new tab:', properties.url);
        return { id: 1, ...properties };
      },
    },
    sidePanel: { setPanelBehavior: async (): Promise<void> => {} },
  };
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: chromeStub });
}

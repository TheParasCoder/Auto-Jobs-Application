// In-memory double of the chrome.* surface this extension uses.
// - storage areas behave like the real thing where it matters: JSON round trip, onChanged only for
//   keys whose value really changed, change events delivered asynchronously to every listener;
// - touching an API that is not listed here throws, so a test fails loudly when code reaches for a
//   permission the extension does not have (cookies, scripting, webRequest, messaging, ...).
import { vi } from 'vitest';

type AnyFn = (...args: never[]) => void;

export function createEvent<L extends AnyFn>() {
  const listeners = new Set<L>();
  return {
    addListener: (listener: L): void => void listeners.add(listener),
    removeListener: (listener: L): void => void listeners.delete(listener),
    hasListener: (listener: L): boolean => listeners.has(listener),
    hasListeners: (): boolean => listeners.size > 0,
    /** test helper */
    emit: (...args: Parameters<L>): void => {
      for (const listener of [...listeners]) listener(...args);
    },
  };
}

type Changes = Record<string, { oldValue?: unknown; newValue?: unknown }>;
type AreaListener = (changes: Changes) => void;
type GlobalListener = (changes: Changes, areaName: string) => void;

function createStorageArea(
  areaName: string,
  globalOnChanged: ReturnType<typeof createEvent<GlobalListener>>,
) {
  const data = new Map<string, string>(); // values are stored as JSON, like the real API
  const onChanged = createEvent<AreaListener>();
  const publish = (changes: Changes): void => {
    if (Object.keys(changes).length === 0) return;
    queueMicrotask(() => {
      onChanged.emit(changes);
      globalOnChanged.emit(changes, areaName);
    });
  };
  const read = (key: string): unknown => {
    const json = data.get(key);
    return json === undefined ? undefined : (JSON.parse(json) as unknown);
  };

  return {
    onChanged,
    async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
      const out: Record<string, unknown> = {};
      if (keys === undefined || keys === null) {
        for (const key of data.keys()) out[key] = read(key);
      } else if (typeof keys === 'string' || Array.isArray(keys)) {
        for (const key of [keys].flat()) if (data.has(key)) out[key] = read(key);
      } else {
        for (const [key, fallback] of Object.entries(keys)) out[key] = data.has(key) ? read(key) : fallback;
      }
      return out;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      const changes: Changes = {};
      for (const [key, value] of Object.entries(items)) {
        const json = JSON.stringify(value) as string | undefined;
        if (json === undefined) continue; // undefined and functions are not storable
        const old = data.get(key);
        if (old === json) continue;
        data.set(key, json);
        changes[key] = {
          ...(old === undefined ? {} : { oldValue: JSON.parse(old) as unknown }),
          newValue: JSON.parse(json) as unknown,
        };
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
      const changes: Changes = {};
      for (const key of data.keys()) changes[key] = { oldValue: read(key) };
      data.clear();
      publish(changes);
    },
    setAccessLevel: vi.fn(async (_options: { accessLevel: string }): Promise<void> => {}),
    /** test helper: everything in the area as one JSON string, to search for values that must not be there */
    dump: (): string => JSON.stringify(Object.fromEntries(data)),
    /** test helper */
    keys: (): string[] => [...data.keys()],
  };
}

export const MOCK_EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
export const MOCK_REDIRECT_URL = `https://${MOCK_EXTENSION_ID}.chromiumapp.org/auth`;

/** Throws for chrome.<anything not listed>, so a missing mock is an obvious failure. */
function strict<T extends object>(namespace: string, target: T): T {
  return new Proxy(target, {
    get(object, property, receiver): unknown {
      if (
        typeof property === 'string' &&
        !(property in object) &&
        property !== 'then' &&
        property !== 'toJSON'
      ) {
        throw new Error(`${namespace}.${property} is not available (see test/chrome-mock.ts)`);
      }
      return Reflect.get(object, property, receiver);
    },
  });
}

export function createChromeMock() {
  const storageOnChanged = createEvent<GlobalListener>();
  const api = {
    runtime: strict('chrome.runtime', {
      id: MOCK_EXTENSION_ID,
      getURL: (path: string): string => `chrome-extension://${MOCK_EXTENSION_ID}/${path.replace(/^\//, '')}`,
      onInstalled: createEvent<(details: { reason: string }) => void>(),
      onStartup: createEvent<() => void>(),
    }),
    storage: strict('chrome.storage', {
      session: createStorageArea('session', storageOnChanged),
      local: createStorageArea('local', storageOnChanged),
      onChanged: storageOnChanged,
    }),
    tabs: strict('chrome.tabs', {
      create: vi.fn(async (properties: { url?: string; active?: boolean }) => ({
        id: 1,
        index: 0,
        ...properties,
      })),
    }),
    identity: strict('chrome.identity', {
      getRedirectURL: (path = ''): string => `https://${MOCK_EXTENSION_ID}.chromiumapp.org/${path}`,
      launchWebAuthFlow: vi.fn(
        async (_details: { url: string; interactive?: boolean }): Promise<string | undefined> => undefined,
      ),
    }),
    sidePanel: strict('chrome.sidePanel', {
      setPanelBehavior: vi.fn(async (_behavior: { openPanelOnActionClick?: boolean }): Promise<void> => {}),
    }),
  };

  return {
    /** what `globalThis.chrome` becomes */
    chrome: strict('chrome', api),
    api,
  };
}

export type ChromeMock = ReturnType<typeof createChromeMock>;

/** Call in beforeEach. With `unstubGlobals: true` Vitest removes the global again after each test. */
export function installChromeMock(): ChromeMock {
  const mock = createChromeMock();
  vi.stubGlobal('chrome', mock.chrome);
  return mock;
}

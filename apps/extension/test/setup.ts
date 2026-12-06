import { webcrypto } from 'node:crypto';
import { locks } from 'node:worker_threads';
import { afterEach } from 'vitest';

// jsdom has no Web Locks API. Node ships a real LockManager, so the single-flight code is tested
// against real lock semantics instead of a fake.
if (!('locks' in navigator)) {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
}
// Node's navigator has no onLine; the code under test treats anything but true as offline.
if (typeof navigator.onLine !== 'boolean') {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
}
if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
}

if (typeof document !== 'undefined') {
  await import('@testing-library/jest-dom/vitest');
  // Vitest runs without globals, so Testing Library cannot register its own cleanup.
  const { cleanup } = await import('@testing-library/react');
  afterEach(() => cleanup());
}

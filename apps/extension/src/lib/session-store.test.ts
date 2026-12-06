import { beforeEach, describe, expect, it } from 'vitest';
import { installChromeMock, type ChromeMock } from '../../test/chrome-mock';
import { tokens } from '../../test/fake-api';
import {
  applyRefresh,
  clearSession,
  onSessionChange,
  parseSession,
  readSession,
  readSessionEndReason,
  SESSION_KEY,
  writeSession,
  type StoredSession,
} from './session-store';

let mock: ChromeMock;
beforeEach(() => {
  mock = installChromeMock();
});

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('session store', () => {
  it('keeps the session in chrome.storage.session and nowhere else', async () => {
    await writeSession(tokens('one'));

    expect(await readSession()).toEqual(tokens('one'));
    expect(mock.api.storage.session.keys()).toEqual([SESSION_KEY]);
    expect(mock.api.storage.local.keys()).toEqual([]);
    expect(mock.api.storage.local.dump()).not.toContain('jaa_at_');
  });

  it('returns null for a missing or malformed session', async () => {
    expect(await readSession()).toBeNull();
    await mock.api.storage.session.set({ [SESSION_KEY]: { accessToken: 'jaa_at_x' } });
    expect(await readSession()).toBeNull();
    expect(parseSession('nope')).toBeNull();
    expect(parseSession({ ...tokens('a'), user: { id: '', email: '' } })).toBeNull();
  });

  it('records why a session ended and forgets the reason on the next sign-in', async () => {
    await writeSession(tokens('one'));
    await clearSession('revoked');

    expect(await readSession()).toBeNull();
    expect(await readSessionEndReason()).toBe('revoked');
    expect(mock.api.storage.session.dump()).not.toContain('jaa_at_');

    await writeSession(tokens('two'));
    expect(await readSessionEndReason()).toBeNull();
  });

  it('notifies listeners about sign-in, refresh and sign-out, and stops after unsubscribe', async () => {
    const seen: (StoredSession | null)[] = [];
    const unsubscribe = onSessionChange((session) => seen.push(session));

    await writeSession(tokens('one'));
    await flush();
    await writeSession(tokens('two'));
    await flush();
    await clearSession();
    await flush();
    expect(seen.map((session) => session?.accessToken ?? null)).toEqual(['jaa_at_one', 'jaa_at_two', null]);

    unsubscribe();
    await writeSession(tokens('three'));
    await flush();
    expect(seen).toHaveLength(3);
  });

  it('keeps the user when a refresh answer has only tokens', () => {
    const current = tokens('one');
    const { user: _user, ...pair } = tokens('two');
    expect(applyRefresh(current, pair)).toEqual({ ...pair, user: current.user });
    expect(applyRefresh(current, { accessToken: 'jaa_at_only' })).toBeNull();
  });
});

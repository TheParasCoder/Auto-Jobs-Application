import { beforeEach, describe, expect, it } from 'vitest';
import { installChromeMock, type ChromeMock } from '../../test/chrome-mock';
import { DEFAULT_PREFS, dismissHint, parsePrefs, PREFS_KEY, readPrefs, updatePrefs } from './prefs';

let mock: ChromeMock;
beforeEach(() => {
  mock = installChromeMock();
});

describe('prefs', () => {
  it('stores UI preferences in chrome.storage.local and merges updates', async () => {
    expect(await readPrefs()).toEqual(DEFAULT_PREFS);
    await updatePrefs({ lastTab: 'history' });
    await updatePrefs({ lastSearchRunId: 'run-1' });
    await updatePrefs({ hiddenSearchRunId: 'run-0' });
    await dismissHint('route-filter');
    await dismissHint('route-filter');

    expect(await readPrefs()).toEqual({
      lastTab: 'history',
      lastSearchRunId: 'run-1',
      hiddenSearchRunId: 'run-0',
      dismissedHints: ['route-filter'],
    });
    expect(mock.api.storage.local.keys()).toEqual([PREFS_KEY]);
    expect(mock.api.storage.session.keys()).toEqual([]);
  });

  it('ignores anything that is not a known, small preference', () => {
    expect(
      parsePrefs({
        lastTab: 42,
        lastSearchRunId: 'x'.repeat(500),
        dismissedHints: ['a', 7, ''],
        token: 'jaa_at_x',
      }),
    ).toEqual({
      lastTab: null,
      lastSearchRunId: null,
      hiddenSearchRunId: null,
      dismissedHints: ['a'],
    });
    expect(parsePrefs('garbage')).toEqual(DEFAULT_PREFS);
  });
});

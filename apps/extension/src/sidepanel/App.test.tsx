// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChromeMock, type ChromeMock } from '../../test/chrome-mock';
import { apiError, installFakeApi, json, tokens, type FakeApi } from '../../test/fake-api';
import { PREFS_KEY } from '../lib/prefs';
import type { Me } from '@jaa/contracts';
import { clearSession, readSession, SESSION_KEY, writeSession } from '../lib/session-store';
import { clearQueryCache } from '../state/query';
import { App } from './App';
import { parsePlace, tabOf } from './places';

let mock: ChromeMock;
let api: FakeApi;
let me: Me;
let policy: { killSwitch: { global: boolean; providers: string[] } } | null;
let counters: object | null;
let home: object | null;

const homeSummary = (overrides: object = {}): object => ({
  journeyStep: 'find_jobs',
  nextAction: { kind: 'start_search', count: 0, applicationId: null, searchRunId: null },
  counters: {
    search: null,
    applications: { ready: 0, needsReview: 0, inProgress: 0, confirmedSubmitted: 0, manuallyReported: 0 },
  },
  outcomes: { heard_back: 0, interview: 0, offer: 0, rejected: 0, no_reply: 0, withdrew: 0 },
  followUps: { items: [], total: 0 },
  autoApply: {
    enabled: false,
    enabledAt: null,
    consentReceiptId: null,
    consent: null,
    run: null,
    submissionsEnabled: true,
  },
  ...overrides,
});

const onboarding = (overrides: Partial<Me['onboarding']> = {}): Me['onboarding'] => ({
  hasParsedCv: true,
  activeCvId: '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11',
  hasApprovedProfile: true,
  questionnaireComplete: true,
  complete: true,
  ...overrides,
});

beforeEach(() => {
  mock = installChromeMock();
  me = {
    user: tokens('x').user,
    onboarding: onboarding(),
    env: 'test',
    features: { submissionsEnabled: true, devAuth: true },
  };
  policy = null;
  counters = null;
  home = homeSummary();
  api = installFakeApi((request) => {
    if (request.url.pathname === '/v1/me') return json(200, me);
    if (request.url.pathname === '/v1/policy' && policy !== null) {
      return json(200, { env: 'test', submissionsEnabled: true, providers: [], ...policy });
    }
    if (request.url.pathname === '/v1/counters' && counters !== null) return json(200, counters);
    if (request.url.pathname === '/v1/home' && home !== null) return json(200, home);
    if (request.url.pathname === '/v1/auth/providers') {
      return json(200, { providers: [{ id: 'google', displayName: 'Google' }] });
    }
    if (request.url.pathname === '/v1/auth/logout') return new Response(null, { status: 204 });
    return apiError(404, 'not_found');
  });
});
afterEach(() => clearQueryCache());

/** The label of the selected bottom tab ("Home", "Profile", "Jobs", "Applied"), or null. */
const selectedTab = async (): Promise<string | null> => {
  const nav = await screen.findByRole('navigation', { name: 'Sections' });
  return (
    within(nav)
      .getAllByRole('tab')
      .find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent ?? null
  );
};
const nav = (): HTMLElement => screen.getByRole('navigation', { name: 'Sections' });
const openTab = (name: string): Promise<void> => userEvent.click(within(nav()).getByRole('tab', { name }));

describe('App shell: signed out', () => {
  it('shows Sign In when there is no session and never calls a signed-in route', async () => {
    render(<App />);

    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(api.to('/v1/me')).toHaveLength(0);
    expect(mock.api.identity.launchWebAuthFlow).not.toHaveBeenCalled();
  });

  it('marks a non-production build with a small chip that names the server', async () => {
    render(<App />);
    const chip = await screen.findByText('Local test build');
    expect(chip).toHaveAttribute('title', expect.stringContaining('https://api.jaa-unit.example'));
  });
});

describe('App shell: setup wizard instead of locked tabs', () => {
  it('opens the Profile setup on the first unfinished step and explains it simply', async () => {
    me.onboarding = onboarding({
      hasParsedCv: false,
      activeCvId: null,
      hasApprovedProfile: false,
      questionnaireComplete: false,
      complete: false,
    });
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await selectedTab()).toBe('Profile');
    const panel = screen.getByRole('tabpanel', { name: 'Profile' });
    expect(within(panel).getByRole('heading', { name: 'Set up your profile' })).toBeInTheDocument();
    expect(panel).toHaveTextContent('Step 1 of 3. Upload your CV as a PDF or Word file.');
    expect(within(panel).getByRole('progressbar', { name: 'Setup progress' })).toHaveAttribute(
      'aria-valuenow',
      '0',
    );
    expect(within(panel).getByRole('button', { name: /Upload CV/ })).toHaveAttribute('aria-current', 'step');
    expect(panel).toHaveTextContent('Upload your CV');
    // No tab is disabled any more: every tab opens.
    for (const tab of within(nav()).getAllByRole('tab')) expect(tab).not.toHaveAttribute('aria-disabled');
  });

  it('shows the setup card instead of Find Jobs or the queue until setup is complete', async () => {
    me.onboarding = onboarding({ hasApprovedProfile: false, questionnaireComplete: false, complete: false });
    await writeSession(tokens('g1'));
    render(<App />);
    expect(await selectedTab()).toBe('Profile');

    await openTab('Jobs');
    expect(await selectedTab()).toBe('Jobs');
    const jobs = screen.getByRole('tabpanel', { name: 'Jobs' });
    expect(within(jobs).getByRole('heading', { name: 'Almost ready to find jobs' })).toBeInTheDocument();
    expect(within(jobs).queryByRole('heading', { name: 'Find Jobs' })).toBeNull();

    await openTab('Applied');
    const applied = screen.getByRole('tabpanel', { name: 'Applied' });
    expect(within(applied).getByRole('heading', { name: 'Almost there!' })).toBeInTheDocument();
    // History needs no finished setup.
    await userEvent.click(within(applied).getByRole('tab', { name: 'History' }));
    expect(await screen.findByRole('heading', { name: 'History' })).toBeInTheDocument();
    expect(api.to('/v1/searches/latest')).toHaveLength(0);
    expect(api.requests.some((request) => request.url.pathname === '/v1/auto-runs/current')).toBe(false);

    // The one big button leads back into the wizard.
    await openTab('Jobs');
    await userEvent.click(screen.getByRole('button', { name: 'Continue setup' }));
    expect(await selectedTab()).toBe('Profile');
  });

  it('opens step 3 when only the job wishes are missing', async () => {
    me.onboarding = onboarding({ questionnaireComplete: false, complete: false });
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await selectedTab()).toBe('Profile');
    expect(screen.getByRole('button', { name: /Your job wishes/ })).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('heading', { name: 'Your job wishes' })).toBeInTheDocument();
    expect(screen.getByRole('tabpanel', { name: 'Profile' })).toHaveTextContent(
      'Tell us what kind of job you want.',
    );

    // Steps are buttons: step 1 opens the CV screen again.
    await userEvent.click(screen.getByRole('button', { name: /Upload CV/ }));
    expect(screen.getByRole('heading', { name: 'Upload your CV' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Upload CV/ })).toHaveAttribute('aria-current', 'step');
  });

  it('asks a user who approved everything but chose no CV to press "Use this CV"', async () => {
    // Uploading never selects a CV, so this is the state of every new user who skipped "Use this CV".
    me.onboarding = onboarding({ activeCvId: null, complete: false });
    await mock.api.storage.local.set({ [PREFS_KEY]: { lastTab: 'find-jobs' } });
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await selectedTab()).toBe('Profile');
    expect(screen.getByText(/Press "Use this CV" to choose the CV we send/)).toBeInTheDocument();
  });

  it('explains the missing CV file on the manual-entry path', async () => {
    me.onboarding = onboarding({ hasParsedCv: false, activeCvId: null, complete: false });
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await selectedTab()).toBe('Profile');
    expect(screen.getByRole('tabpanel', { name: 'Profile' })).toHaveTextContent(
      'Upload your CV as a PDF or Word file.',
    );
  });

  it('never mounts a screen that needs setup, whatever the reason setup is incomplete', async () => {
    // Every flag this build knows is set, yet the server says setup is not complete.
    me.onboarding = onboarding({ complete: false });
    await mock.api.storage.local.set({ [PREFS_KEY]: { lastTab: 'review-queue' } });
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await selectedTab()).toBe('Profile');
    expect(screen.getByText(/A few details are still missing/)).toBeInTheDocument();
    await openTab('Applied');
    expect(screen.getByRole('heading', { name: 'Almost there!' })).toBeInTheDocument();
    expect(api.to('/v1/applications')).toHaveLength(0);
  });

  it('shows the setup progress on Home while setup is unfinished', async () => {
    me.onboarding = onboarding({ hasApprovedProfile: false, questionnaireComplete: false, complete: false });
    // Even when the Home answer cannot be loaded, the setup step is known from `me`.
    home = null;
    await writeSession(tokens('g1'));
    render(<App />);
    await selectedTab();

    await openTab('Home');
    const panel = screen.getByRole('tabpanel', { name: 'Home' });
    // "You are here" comes from `me` at once: the details still need checking.
    const journey = within(panel).getByRole('region', { name: 'Your journey' });
    expect(journey).toHaveTextContent('Step 3 of 8');
    expect(within(journey).getByText('You are here').closest('li')).toHaveTextContent('Check details');
    expect(within(panel).queryByRole('button', { name: 'Find jobs' })).toBeNull();
    await userEvent.click(within(panel).getByRole('button', { name: 'Check details' }));
    expect(await selectedTab()).toBe('Profile');
  });
});

describe('App shell: signed in', () => {
  it('opens Home by default, with a landmark structure, a greeting and a live region', async () => {
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await selectedTab()).toBe('Home');
    expect(screen.getByRole('banner')).toHaveTextContent('Job Application Assistant');
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(nav()).toBeInTheDocument();
    expect(
      within(nav())
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Home', 'Profile', 'Jobs', 'Applied']);
    expect(screen.getByRole('heading', { name: /Hi Asha/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Find jobs' })).toBeInTheDocument();
    expect(screen.getByTestId('live-region')).toHaveAttribute('aria-live', 'polite');
  });

  it('moves between the bottom tabs with the arrow keys', async () => {
    await writeSession(tokens('g1'));
    render(<App />);
    expect(await selectedTab()).toBe('Home');

    within(nav()).getByRole('tab', { name: 'Home' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(await selectedTab()).toBe('Profile');
    expect(within(nav()).getByRole('tab', { name: 'Profile' })).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(await selectedTab()).toBe('Applied');
  });

  it('shows where the user is on Home, with one big button that opens the guided mode', async () => {
    home = homeSummary({
      journeyStep: 'apply',
      nextAction: { kind: 'submit_guided', count: 2, applicationId: null, searchRunId: null },
      counters: {
        search: null,
        applications: { ready: 2, needsReview: 0, inProgress: 0, confirmedSubmitted: 4, manuallyReported: 3 },
      },
      outcomes: { heard_back: 0, interview: 3, offer: 0, rejected: 1, no_reply: 0, withdrew: 0 },
    });
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await screen.findByRole('heading', { name: '2 jobs are ready for you' })).toBeInTheDocument();
    const results = screen.getByRole('region', { name: 'Your results' });
    expect(results).toHaveTextContent('7 applied');
    expect(results).toHaveTextContent('3 interviews');
    expect(results).toHaveTextContent('1 rejected');

    await userEvent.click(screen.getByRole('button', { name: 'Start applying' }));
    expect(await selectedTab()).toBe('Applied');
    // The guided mode opens at once (it asks for the guided queue).
    await waitFor(() => expect(api.to('/v1/applications/guided').length).toBeGreaterThan(0));
  });

  it('says so in every screen while the operator has switched automatic sending off', async () => {
    policy = { killSwitch: { global: true, providers: [] } };
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await screen.findByText('Automatic sending is switched off')).toBeInTheDocument();
    await openTab('Applied');
    expect(screen.getByText('Automatic sending is switched off')).toBeInTheDocument();
  });

  it('shows no kill-switch banner while the switch is off or the policy is unknown', async () => {
    policy = { killSwitch: { global: false, providers: [] } };
    await writeSession(tokens('g1'));
    render(<App />);
    await selectedTab();
    await waitFor(() => expect(api.to('/v1/policy').length).toBeGreaterThan(0));
    expect(screen.queryByText('Automatic sending is switched off')).toBeNull();
  });

  it('restores the last place once setup is complete and remembers the next one', async () => {
    await mock.api.storage.local.set({ [PREFS_KEY]: { lastTab: 'history' } });
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await selectedTab()).toBe('Applied');
    expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');

    await openTab('Jobs');
    expect(await selectedTab()).toBe('Jobs');
    await waitFor(async () =>
      expect(await mock.api.storage.local.get(PREFS_KEY)).toMatchObject({
        [PREFS_KEY]: { lastTab: 'find-jobs' },
      }),
    );
    await openTab('Home');
    await waitFor(async () =>
      expect(await mock.api.storage.local.get(PREFS_KEY)).toMatchObject({ [PREFS_KEY]: { lastTab: 'home' } }),
    );
    // Preferences hold nothing sensitive.
    expect(mock.api.storage.local.dump()).not.toContain('jaa_');
    expect(mock.api.storage.local.dump()).not.toContain('example.com');
  });

  it('loads `me` again when a screen that reads the feature flags opens', async () => {
    await writeSession(tokens('g1'));
    render(<App />);
    expect(await selectedTab()).toBe('Home');
    const before = api.to('/v1/me').length;

    // The operator enabled sending after the panel was opened.
    me = { ...me, features: { ...me.features, submissionsEnabled: false } };
    await openTab('Applied');
    await waitFor(() => expect(api.to('/v1/me').length).toBe(before + 1));
    await openTab('Jobs');
    await waitFor(() => expect(api.to('/v1/me').length).toBe(before + 2));
    // Home reads no flags: no extra load.
    await openTab('Home');
    expect(api.to('/v1/me').length).toBe(before + 2);
  });

  it('reaches Account from the avatar menu and signs out from there', async () => {
    await writeSession(tokens('g1'));
    render(<App />);
    await selectedTab();

    const avatar = within(screen.getByRole('banner')).getByRole('button', { name: 'Account' });
    expect(avatar).toHaveTextContent('AV');
    await userEvent.click(avatar);
    const menu = screen.getByRole('menu', { name: 'Account' });
    expect(menu).toHaveTextContent('asha.verma@example.com');
    expect(within(menu).getByRole('menuitem', { name: 'My account' })).toHaveFocus();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'My account' }));

    const account = screen.getByRole('region', { name: 'Account' });
    expect(account).toHaveTextContent('asha.verma@example.com');
    expect(await selectedTab()).toBeNull();
    // Tokens never reach the DOM.
    expect(document.documentElement.outerHTML).not.toContain('jaa_at_');

    await userEvent.click(within(account).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(api.to('/v1/auth/logout')).toHaveLength(1);
    expect(await readSession()).toBeNull();
    expect(mock.api.storage.session.keys()).not.toContain(SESSION_KEY);
  });

  it('goes back from Account to where the user was', async () => {
    await mock.api.storage.local.set({ [PREFS_KEY]: { lastTab: 'find-jobs' } });
    await writeSession(tokens('g1'));
    render(<App />);
    expect(await selectedTab()).toBe('Jobs');

    await userEvent.click(screen.getByRole('button', { name: 'Account' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'My account' }));
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await selectedTab()).toBe('Jobs');
  });

  it('signs out from the avatar menu, and the menu closes with Escape', async () => {
    await writeSession(tokens('g1'));
    render(<App />);
    await selectedTab();
    const avatar = screen.getByRole('button', { name: 'Account' });

    await userEvent.click(avatar);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(avatar).toHaveFocus();
    expect(avatar).toHaveAttribute('aria-expanded', 'false');

    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(await readSession()).toBeNull();
    await waitFor(() => expect(document.querySelector('[aria-live]')).toHaveTextContent('Signed out'));
  });

  it('returns to Sign In with an explanation when the session expires elsewhere', async () => {
    await writeSession(tokens('g1'));
    render(<App />);
    await selectedTab();

    await act(() => clearSession('expired'));

    expect(await screen.findByText('Your session ended. Sign in again to continue.')).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('signs out when the server says the session was revoked', async () => {
    await writeSession(tokens('g1'));
    api.setHandler((request) =>
      request.url.pathname === '/v1/me' ? apiError(401, 'session_revoked') : json(200, { providers: [] }),
    );
    render(<App />);

    expect(await screen.findByText(/This session was ended/)).toBeInTheDocument();
    expect(await readSession()).toBeNull();
  });

  it('shows the offline banner and an error with retry when the account cannot be loaded', async () => {
    await writeSession(tokens('g1'));
    api.setHandler(() => {
      throw new TypeError('Failed to fetch');
    });
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    render(<App />);

    expect(await screen.findByText('You are offline')).toBeInTheDocument();
    // It says what to do, and does not promise to keep changes that are never queued.
    expect(
      screen.getByText('You can still look around. Connect again to save changes or apply.'),
    ).toBeInTheDocument();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your account could not be loaded');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeDisabled();
    // Being offline is not a reason to forget the session.
    expect(await readSession()).not.toBeNull();

    online.mockReturnValue(true);
    api.setHandler(() => json(200, me));
    // Back online: the account is loaded again without the user having to ask.
    act(() => void window.dispatchEvent(new Event('online')));
    expect(await selectedTab()).toBe('Home');
    expect(screen.queryByText('You are offline')).toBeNull();
  });
});

describe('places', () => {
  it('maps every screen to its tab and reads remembered places from older builds', () => {
    expect(tabOf('home')).toBe('home');
    expect(tabOf('review-cv')).toBe('profile');
    expect(tabOf('preferences')).toBe('profile');
    expect(tabOf('find-jobs')).toBe('jobs');
    expect(tabOf('review-queue')).toBe('applied');
    expect(tabOf('history')).toBe('applied');
    expect(tabOf('account')).toBeNull();
    expect(parsePlace('home')).toBe('home');
    expect(parsePlace('history')).toBe('history');
    expect(parsePlace('account')).toBeNull();
    expect(parsePlace('settings')).toBeNull();
    expect(parsePlace(null)).toBeNull();
  });
});

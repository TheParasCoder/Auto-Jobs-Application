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

let mock: ChromeMock;
let api: FakeApi;
let me: Me;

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
  api = installFakeApi((request) => {
    if (request.url.pathname === '/v1/me') return json(200, me);
    if (request.url.pathname === '/v1/auth/providers') {
      return json(200, { providers: [{ id: 'google', displayName: 'Google' }] });
    }
    if (request.url.pathname === '/v1/auth/logout') return new Response(null, { status: 204 });
    return apiError(404, 'not_found');
  });
});
afterEach(() => clearQueryCache());

const selectedTab = async (): Promise<string | null> =>
  (await screen.findAllByRole('tab')).find((tab) => tab.getAttribute('aria-selected') === 'true')
    ?.textContent ?? null;

describe('App shell', () => {
  it('shows Sign In when there is no session and never calls a signed-in route', async () => {
    render(<App />);

    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(api.to('/v1/me')).toHaveLength(0);
    expect(mock.api.identity.launchWebAuthFlow).not.toHaveBeenCalled();
  });

  it('marks a non-production build', async () => {
    render(<App />);
    expect(await screen.findByText(/Local test build/)).toBeInTheDocument();
    expect(screen.getByText('https://api.jaa-unit.example')).toBeInTheDocument();
  });

  it('routes a signed-in user to the first incomplete onboarding step and locks what needs onboarding', async () => {
    me.onboarding = onboarding({ hasApprovedProfile: false, questionnaireComplete: false, complete: false });
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await selectedTab()).toBe('Review CV');
    expect(screen.getByRole('tabpanel', { name: 'Review CV' })).toHaveTextContent('Upload your CV');
    expect(screen.getByRole('tab', { name: 'Find Jobs' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('tab', { name: 'Review Queue' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/Step 1: upload your CV/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Find Jobs' }));
    expect(await selectedTab()).toBe('Review CV');
    await userEvent.click(screen.getByRole('tab', { name: 'History' }));
    expect(await selectedTab()).toBe('History');
  });

  it('routes to Preferences when only the questionnaire is missing', async () => {
    me.onboarding = onboarding({ questionnaireComplete: false, complete: false });
    await writeSession(tokens('g1'));
    render(<App />);
    expect(await selectedTab()).toBe('Preferences');
  });

  it('restores the last tab once onboarding is complete and remembers the next one', async () => {
    await mock.api.storage.local.set({ [PREFS_KEY]: { lastTab: 'history' } });
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await selectedTab()).toBe('History');
    expect(screen.getByRole('tab', { name: 'Find Jobs' })).not.toHaveAttribute('aria-disabled');

    await userEvent.click(screen.getByRole('tab', { name: 'Review Queue' }));
    expect(await selectedTab()).toBe('Review Queue');
    await waitFor(async () =>
      expect(await mock.api.storage.local.get(PREFS_KEY)).toMatchObject({
        [PREFS_KEY]: { lastTab: 'review-queue' },
      }),
    );
    // Preferences hold nothing sensitive.
    expect(mock.api.storage.local.dump()).not.toContain('jaa_');
    expect(mock.api.storage.local.dump()).not.toContain('example.com');
  });

  it('opens Find Jobs by default, with a landmark structure and a live region', async () => {
    await writeSession(tokens('g1'));
    render(<App />);

    expect(await selectedTab()).toBe('Find Jobs');
    expect(screen.getByRole('banner')).toHaveTextContent('Job Application Assistant');
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Sections' })).toBeInTheDocument();
    expect(screen.getByTestId('live-region')).toHaveAttribute('aria-live', 'polite');
  });

  it('reaches Account from the header and signs out from there', async () => {
    await writeSession(tokens('g1'));
    render(<App />);
    await selectedTab();

    await userEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Account' }));
    const account = screen.getByRole('region', { name: 'Account' });
    expect(account).toHaveTextContent('asha.verma@example.com');
    // Tokens never reach the DOM.
    expect(document.documentElement.outerHTML).not.toContain('jaa_at_');

    await userEvent.click(within(account).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(api.to('/v1/auth/logout')).toHaveLength(1);
    expect(await readSession()).toBeNull();
    expect(mock.api.storage.session.keys()).not.toContain(SESSION_KEY);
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
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your account could not be loaded');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeDisabled();
    // Being offline is not a reason to forget the session.
    expect(await readSession()).not.toBeNull();

    online.mockReturnValue(true);
    api.setHandler(() => json(200, me));
    act(() => void window.dispatchEvent(new Event('online')));
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await selectedTab()).toBe('Find Jobs');
    expect(screen.queryByText('You are offline')).toBeNull();
  });
});

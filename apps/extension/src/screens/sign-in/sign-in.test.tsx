// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChromeMock, MOCK_REDIRECT_URL, type ChromeMock } from '../../../test/chrome-mock';
import { apiError, installFakeApi, json, tokens, type FakeApi } from '../../../test/fake-api';
import { readSession } from '../../lib/session-store';
import { clearQueryCache } from '../../state/query';
import { SignInScreen } from '.';

let mock: ChromeMock;
let api: FakeApi;
let providers: unknown[];

beforeEach(() => {
  mock = installChromeMock();
  providers = [{ id: 'google', displayName: 'Google', startPath: '/v1/auth/google/start' }];
  api = installFakeApi((request) => {
    if (request.url.pathname === '/v1/auth/providers') return json(200, { providers });
    if (request.url.pathname === '/v1/auth/redeem') return json(200, tokens('fresh'));
    return apiError(404, 'not_found');
  });
});
afterEach(() => clearQueryCache());

const googleButton = (): HTMLElement => screen.getByRole('button', { name: 'Continue with Google' });

describe('Sign In screen', () => {
  it('idle: product name, description and one explicit sign-in button; nothing starts by itself', async () => {
    render(<SignInScreen />);

    expect(screen.getByRole('heading', { level: 1, name: 'Job Application Assistant' })).toBeInTheDocument();
    expect(screen.getByText('Find jobs and prepare applications from your own CV.')).toBeInTheDocument();
    expect(googleButton()).toBeEnabled();
    // The journey is shown signed out too: the first step is "Sign in".
    const journey = screen.getByRole('region', { name: 'Your journey' });
    expect(journey).toHaveTextContent('Step 1 of 8');
    expect(within(journey).getByText('You are here').closest('li')).toHaveTextContent('Sign in');
    await waitFor(() => expect(api.to('/v1/auth/providers')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Use a demo account' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mock.api.identity.launchWebAuthFlow).not.toHaveBeenCalled();
  });

  it('offers the demo account only when the server lists the dev provider', async () => {
    providers = [
      { id: 'google', displayName: 'Google', startPath: '/v1/auth/google/start' },
      { id: 'dev', displayName: 'Demo accounts', startPath: '/v1/auth/dev/start' },
    ];
    render(<SignInScreen />);

    const demo = await screen.findByRole('button', { name: 'Use a demo account' });
    mock.api.identity.launchWebAuthFlow.mockRejectedValue(new Error('The user did not approve access.'));
    await userEvent.click(demo);
    const started = new URL(mock.api.identity.launchWebAuthFlow.mock.calls[0]![0].url);
    expect(started.pathname).toBe('/v1/auth/dev/start');
  });

  it('waiting: says so and blocks a second flow until the window answers', async () => {
    let finish: (url: string | undefined) => void = () => undefined;
    mock.api.identity.launchWebAuthFlow.mockImplementation(
      () => new Promise<string | undefined>((resolve) => (finish = resolve)),
    );
    render(<SignInScreen />);

    await userEvent.click(googleButton());

    expect(await screen.findByText(/Waiting for the sign-in window/)).toBeInTheDocument();
    expect(googleButton()).toBeDisabled();
    expect(googleButton()).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => expect(mock.api.identity.launchWebAuthFlow).toHaveBeenCalledTimes(1));

    finish(undefined);
    await waitFor(() => expect(googleButton()).toBeEnabled());
  });

  it('cancelled: a calm status message, not an error', async () => {
    mock.api.identity.launchWebAuthFlow.mockRejectedValue(new Error('The user did not approve access.'));
    render(<SignInScreen />);

    await userEvent.click(googleButton());

    expect(await screen.findByText('Sign-in was cancelled')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(googleButton()).toBeEnabled();
    expect(await readSession()).toBeNull();
  });

  it('error: an alert with a safe message when the redirect cannot be verified', async () => {
    mock.api.identity.launchWebAuthFlow.mockResolvedValue(`${MOCK_REDIRECT_URL}?code=abc&state=forged`);
    render(<SignInScreen />);

    await userEvent.click(googleButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Sign-in did not work');
    expect(alert).toHaveTextContent('Sign-in could not be verified. Please try again.');
    expect(api.to('/v1/auth/redeem')).toHaveLength(0);
    expect(googleButton()).toBeEnabled();
  });

  it('signs in on a verified redirect and keeps the tokens out of the page', async () => {
    mock.api.identity.launchWebAuthFlow.mockImplementation(async ({ url }) => {
      const state = new URL(url).searchParams.get('state') ?? '';
      return `${MOCK_REDIRECT_URL}?code=handoff-1&state=${state}`;
    });
    render(<SignInScreen />);

    await userEvent.click(googleButton());

    await waitFor(async () => expect(await readSession()).toMatchObject({ accessToken: 'jaa_at_fresh' }));
    expect(document.documentElement.outerHTML).not.toContain('jaa_at_');
    expect(document.documentElement.outerHTML).not.toContain('jaa_rt_');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(mock.api.storage.local.keys()).toEqual([]);
  });

  it('offline: explains it and disables signing in', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    render(<SignInScreen />);

    expect(screen.getByText('Connect to the internet to sign in.')).toBeInTheDocument();
    expect(googleButton()).toBeDisabled();
    expect(api.requests).toHaveLength(0);
  });

  it('says why the previous session ended', () => {
    const { rerender } = render(<SignInScreen endReason="expired" />);
    expect(screen.getByRole('status')).toHaveTextContent('Your session ended. Sign in again to continue.');
    rerender(<SignInScreen endReason="deleted" />);
    expect(screen.getByRole('status')).toHaveTextContent('Your account and all its data were deleted.');
    rerender(<SignInScreen endReason="signed_out" />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

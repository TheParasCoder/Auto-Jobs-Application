import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installChromeMock, MOCK_REDIRECT_URL, type ChromeMock } from '../../test/chrome-mock';
import { apiError, installFakeApi, json, tokens, type FakeApi } from '../../test/fake-api';
import { listAuthProviders, pkceChallenge, signIn, signOut, signOutEverywhere } from './auth';
import { readSession, readSessionEndReason, SESSION_KEY, writeSession } from './session-store';

let mock: ChromeMock;
let api: FakeApi;

beforeEach(() => {
  mock = installChromeMock();
  api = installFakeApi((request) => {
    if (request.url.pathname === '/v1/auth/redeem') return json(200, tokens('fresh'));
    return apiError(404, 'not_found');
  });
});

/** Makes the sign-in window answer like the server would: back to the redirect URL with a code. */
function completeFlow(overrides: { state?: string; query?: string; base?: string } = {}): { started: URL[] } {
  const started: URL[] = [];
  mock.api.identity.launchWebAuthFlow.mockImplementation(async ({ url }) => {
    const start = new URL(url);
    started.push(start);
    const state = overrides.state ?? start.searchParams.get('state') ?? '';
    return `${overrides.base ?? MOCK_REDIRECT_URL}?${overrides.query ?? `code=handoff-code-123&state=${state}`}`;
  });
  return { started };
}

describe('signIn', () => {
  it('runs the PKCE flow and stores the tokens only in session storage', async () => {
    const { started } = completeFlow();

    expect(await signIn()).toEqual({ status: 'signed_in' });

    const start = started[0]!;
    expect(start.origin + start.pathname).toBe('https://api.jaa-unit.example/v1/auth/google/start');
    expect(start.searchParams.get('redirect_uri')).toBe(MOCK_REDIRECT_URL);
    expect(start.searchParams.get('code_challenge_method')).toBe('S256');
    expect(start.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(start.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mock.api.identity.launchWebAuthFlow).toHaveBeenCalledWith({ url: start.href, interactive: true });

    const redeem = api.to('/v1/auth/redeem')[0]!;
    const body = redeem.body as { code: string; codeVerifier: string };
    expect(redeem.method).toBe('POST');
    expect(redeem.init.credentials).toBe('omit');
    expect(redeem.headers.has('Authorization')).toBe(false);
    expect(body.code).toBe('handoff-code-123');
    expect(body.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The challenge sent to the server is bound to the verifier that redeems the code.
    expect(await pkceChallenge(body.codeVerifier)).toBe(start.searchParams.get('code_challenge'));
    // Neither the verifier nor the state ever travels in the start URL or is written to storage.
    expect(start.href).not.toContain(body.codeVerifier);
    for (const area of [mock.api.storage.session, mock.api.storage.local]) {
      expect(area.dump()).not.toContain(body.codeVerifier);
      expect(area.dump()).not.toContain(start.searchParams.get('state')!);
    }

    expect(await readSession()).toEqual(tokens('fresh'));
    expect(mock.api.storage.session.keys()).toEqual([SESSION_KEY]);
    expect(mock.api.storage.local.keys()).toEqual([]);
    expect(mock.api.storage.local.dump()).not.toContain('jaa_');
  });

  it('rejects a redirect whose state does not match and never redeems its code', async () => {
    completeFlow({ state: 'someone-elses-state-000000' });

    const outcome = await signIn();

    expect(outcome).toMatchObject({ status: 'error', code: 'auth_state_invalid' });
    expect(api.requests).toHaveLength(0);
    expect(await readSession()).toBeNull();
  });

  it('rejects a redirect without a state or without a code', async () => {
    completeFlow({ query: 'code=handoff-code-123' });
    expect(await signIn()).toMatchObject({ status: 'error', code: 'auth_state_invalid' });

    mock.api.identity.launchWebAuthFlow.mockImplementation(async ({ url }) => {
      const state = new URL(url).searchParams.get('state') ?? '';
      return `${MOCK_REDIRECT_URL}?state=${state}`;
    });
    expect(await signIn()).toMatchObject({ status: 'error', code: 'auth_handoff_invalid' });
    expect(api.requests).toHaveLength(0);
  });

  it('rejects a result that is not our redirect URL', async () => {
    completeFlow({ base: 'https://attacker.example/auth' });
    expect(await signIn()).toMatchObject({ status: 'error', code: 'auth_state_invalid' });
    expect(api.requests).toHaveLength(0);
  });

  it('treats a closed sign-in window as cancelled, not as an error', async () => {
    mock.api.identity.launchWebAuthFlow.mockRejectedValue(new Error('The user did not approve access.'));

    expect(await signIn()).toEqual({ status: 'cancelled' });
    expect(api.requests).toHaveLength(0);
    expect(await readSession()).toBeNull();
  });

  it('treats error=auth_cancelled from the server as cancelled', async () => {
    completeFlow({ query: 'error=auth_cancelled&state=whatever' });
    expect(await signIn()).toEqual({ status: 'cancelled' });
    expect(api.requests).toHaveLength(0);
  });

  it('allows only one flow at a time', async () => {
    let finish: (url: string | undefined) => void = () => undefined;
    mock.api.identity.launchWebAuthFlow.mockImplementation(
      () => new Promise<string | undefined>((resolve) => (finish = resolve)),
    );
    const first = signIn();
    expect(await signIn()).toEqual({ status: 'busy' });
    await vi.waitFor(() => expect(mock.api.identity.launchWebAuthFlow).toHaveBeenCalledTimes(1));
    finish(undefined);
    expect(await first).toEqual({ status: 'cancelled' });

    mock.api.identity.launchWebAuthFlow.mockRejectedValue(
      new Error('Only one web auth flow is allowed at a time.'),
    );
    expect(await signIn()).toEqual({ status: 'busy' });
  });

  it('reports a refused handoff with the server message and stores nothing', async () => {
    completeFlow();
    api.setHandler(() => apiError(400, 'auth_handoff_invalid', 'This sign-in attempt is no longer valid.'));

    expect(await signIn()).toEqual({
      status: 'error',
      code: 'auth_handoff_invalid',
      message: 'This sign-in attempt is no longer valid.',
    });
    expect(await readSession()).toBeNull();
  });

  it('uses the start path the server lists for a provider', async () => {
    const { started } = completeFlow();
    expect(await signIn('/v1/auth/dev/start')).toEqual({ status: 'signed_in' });
    expect(started[0]?.pathname).toBe('/v1/auth/dev/start');
  });

  it.each([
    '/v1/auth/../admin/start',
    'https://attacker.example/v1/auth/google/start',
    '//attacker.example/start',
    '/v1/me',
  ])('refuses the start path %s', async (startPath) => {
    expect(await signIn(startPath)).toMatchObject({ status: 'error', code: 'validation_failed' });
    expect(mock.api.identity.launchWebAuthFlow).not.toHaveBeenCalled();
  });

  it('refuses a start path while keeping the window closed', async () => {
    expect(await signIn('/v1/auth/Google/start?x=1')).toMatchObject({
      status: 'error',
      code: 'validation_failed',
    });
    expect(mock.api.identity.launchWebAuthFlow).not.toHaveBeenCalled();
  });

  it('does not open a window while offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(await signIn()).toEqual({ status: 'offline' });
    expect(mock.api.identity.launchWebAuthFlow).not.toHaveBeenCalled();
  });
});

describe('sign out', () => {
  it('forgets the session even when the server cannot be reached', async () => {
    await writeSession(tokens('one'));
    api.setHandler(() => {
      throw new TypeError('Failed to fetch');
    });

    await signOut();

    expect(api.to('/v1/auth/logout')[0]?.headers.get('Authorization')).toBe('Bearer jaa_at_one');
    expect(await readSession()).toBeNull();
    expect(await readSessionEndReason()).toBe('signed_out');
  });

  it('signs out everywhere only when the server confirmed it', async () => {
    await writeSession(tokens('one'));
    api.setHandler(() => apiError(503, 'service_unavailable'));
    await expect(signOutEverywhere()).rejects.toMatchObject({ code: 'service_unavailable' });
    expect(await readSession()).not.toBeNull();

    api.setHandler(() => new Response(null, { status: 204 }));
    await signOutEverywhere();
    expect(api.to('/v1/auth/revoke-all')).toHaveLength(2);
    expect(await readSession()).toBeNull();
  });
});

describe('listAuthProviders', () => {
  it('normalises the server list and drops malformed entries', async () => {
    api.setHandler(() =>
      json(200, {
        providers: [
          { id: 'google', displayName: 'Google', startPath: '/v1/auth/google/start' },
          { id: 'dev', displayName: 'Demo accounts', startPath: 'https://attacker.example/start' },
          { id: 'dev', displayName: 'Demo accounts' },
          'dev',
          7,
        ],
      }),
    );
    expect(await listAuthProviders()).toEqual([
      { id: 'google', displayName: 'Google', startPath: '/v1/auth/google/start' },
    ]);
    expect(api.requests[0]?.headers.has('Authorization')).toBe(false);
  });
});

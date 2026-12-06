import { beforeEach, describe, expect, it } from 'vitest';
import { installChromeMock } from '../../test/chrome-mock';
import {
  apiError,
  installFakeApi,
  json,
  tokens,
  type FakeApi,
  type RecordedRequest,
} from '../../test/fake-api';
import {
  api,
  ApiError,
  buildUrl,
  createApiClient,
  isNetworkFailure,
  newIdempotencyKey,
  type RouteMeta,
} from './api-client';
import { clearSession, readSession, readSessionEndReason, writeSession } from './session-store';

/** A route that is not in the contracts table, for `request` and `buildUrl`. */
const thingRoute: RouteMeta = {
  id: 'thingGet',
  method: 'GET',
  path: '/v1/things/:thingId',
  auth: 'session',
  kind: 'json',
  successStatus: 200,
  idempotencyKey: 'none',
};

const bearer = (request: RecordedRequest): string | null => request.headers.get('Authorization');

let fake: FakeApi;
beforeEach(() => {
  installChromeMock();
  fake = installFakeApi(() => json(200, { id: 'ok', items: [] }));
});

describe('requests', () => {
  it('sends the bearer token, no cookies, and builds the URL from params and query', async () => {
    await writeSession(tokens('g1'));

    expect(
      await api.request(thingRoute, { params: { thingId: 'a/b c' }, query: { limit: 5, tag: ['x', 'y'] } }),
    ).toEqual({ id: 'ok', items: [] });
    // The typed call builds the same kind of URL from the contracts route table.
    await api.call('searchResults', {
      params: { runId: '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11' },
      query: { limit: 5 },
    });
    expect(fake.requests[1]?.url.href).toBe(
      'https://api.jaa-unit.example/v1/searches/0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11/results?limit=5',
    );

    const request = fake.requests[0]!;
    expect(request.url.href).toBe('https://api.jaa-unit.example/v1/things/a%2Fb%20c?limit=5&tag=x&tag=y');
    expect(request.method).toBe('GET');
    expect(bearer(request)).toBe('Bearer jaa_at_g1');
    expect(request.init.credentials).toBe('omit');
    expect(request.init.redirect).toBe('error');
    expect(request.init.signal).toBeInstanceOf(AbortSignal);
    expect(request.headers.has('Idempotency-Key')).toBe(false);
  });

  it('refuses to build a URL with a missing path parameter', () => {
    expect(() => buildUrl('https://api.jaa-unit.example', thingRoute, {})).toThrow(/Missing path parameter/);
  });

  it('does not call the server for a session route when signed out', async () => {
    await expect(api.call('resumeList')).rejects.toMatchObject({ code: 'unauthenticated', status: 401 });
    expect(fake.requests).toHaveLength(0);
  });

  it('sends JSON bodies as JSON and FormData untouched', async () => {
    await writeSession(tokens('g1'));
    await api.call('searchStart', { body: { titles: ['x'] } });
    const form = new FormData();
    form.set('file', new Blob(['%PDF-1.7']), 'cv.pdf');
    await api.upload('resumeUpload', form);

    expect(fake.requests[0]?.headers.get('Content-Type')).toBe('application/json');
    expect(fake.requests[0]?.body).toEqual({ titles: ['x'] });
    expect(fake.requests[1]?.headers.has('Content-Type')).toBe(false);
    expect(fake.requests[1]?.body).toBe(form);
  });

  it('returns undefined for 204 and a blob with its file name for downloads', async () => {
    await writeSession(tokens('g1'));
    fake.setHandler((request) =>
      request.url.pathname === '/v1/resumes/r1/download'
        ? new Response('bytes', {
            status: 200,
            headers: {
              'Content-Type': 'application/pdf',
              'Content-Disposition': `attachment; filename*=UTF-8''asha%20cv.pdf`,
            },
          })
        : new Response(null, { status: 204 }),
    );

    expect(await api.call('resumeList')).toBeUndefined();
    const file = await api.download('resumeDownload', { params: { resumeId: 'r1' } });
    expect(file.filename).toBe('asha cv.pdf');
    expect(file.contentType).toBe('application/pdf');
    expect(await file.blob.text()).toBe('bytes');
  });
});

describe('errors', () => {
  it('maps the error envelope to ApiError', async () => {
    await writeSession(tokens('g1'));
    fake.setHandler(() =>
      json(409, {
        error: {
          code: 'version_conflict',
          message: 'Someone changed this first.',
          details: { expectedVersion: 3 },
          requestId: 'req_42',
        },
      }),
    );

    const error = await api.call('resumeList').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      name: 'ApiError',
      kind: 'api',
      code: 'version_conflict',
      status: 409,
      message: 'Someone changed this first.',
      details: { expectedVersion: 3 },
      requestId: 'req_42',
    });
    // An ordinary error does not end the session.
    expect(await readSession()).not.toBeNull();
  });

  it('never shows the text of an answer that is not our envelope', async () => {
    await writeSession(tokens('g1'));
    fake.setHandler(
      () =>
        new Response('<html>502 Bad Gateway nginx</html>', {
          status: 502,
          headers: { 'X-Request-Id': 'req_7' },
        }),
    );

    const error = (await api.call('resumeList').catch((caught: unknown) => caught)) as ApiError;

    expect(error.code).toBe('service_unavailable');
    expect(error.message).not.toContain('nginx');
    expect(error.requestId).toBe('req_7');
  });

  it('reports network failures and timeouts as such and keeps the session', async () => {
    await writeSession(tokens('g1'));
    fake.setHandler(() => {
      throw new TypeError('Failed to fetch');
    });
    const offline = await api.call('resumeList').catch((caught: unknown) => caught);
    expect(offline).toMatchObject({ kind: 'network', code: 'network_error', status: 0 });
    expect(isNetworkFailure(offline)).toBe(true);

    fake.setHandler(
      (request) =>
        new Promise<Response>((_resolve, reject) => {
          const abort = (): void => reject(new DOMException('aborted', 'AbortError'));
          if (request.init.signal?.aborted === true) abort();
          request.init.signal?.addEventListener('abort', abort);
        }),
    );
    await expect(api.call('resumeList', { timeoutMs: 5 })).rejects.toMatchObject({
      kind: 'timeout',
      code: 'timeout',
    });

    const controller = new AbortController();
    const pending = api.call('resumeList', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
    expect(await readSession()).not.toBeNull();
  });
});

describe('token refresh', () => {
  it('refreshes once for concurrent 401s and retries every call exactly once', async () => {
    const server = { state: { refreshCalls: 0 } };
    await writeSession(tokens('g1'));
    // The server already wants g2: every call below gets session_expired first.
    fake.setHandler(async (request) => {
      if (request.url.pathname === '/v1/auth/refresh') {
        server.state.refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        const { user: _user, ...pair } = tokens('g2');
        return json(200, pair);
      }
      return bearer(request) === 'Bearer jaa_at_g2'
        ? json(200, { items: ['done'] })
        : apiError(401, 'session_expired');
    });

    const results = await Promise.all(Array.from({ length: 6 }, () => api.call('resumeList')));

    expect(results).toEqual(Array.from({ length: 6 }, () => ({ items: ['done'] })));
    expect(server.state.refreshCalls).toBe(1);
    expect(fake.to('/v1/auth/refresh')[0]?.body).toEqual({ refreshToken: 'jaa_rt_g1' });
    expect(fake.to('/v1/auth/refresh')[0]?.headers.has('Authorization')).toBe(false);
    const calls = fake.to('/v1/resumes');
    expect(calls.filter((request) => bearer(request) === 'Bearer jaa_at_g1')).toHaveLength(6);
    expect(calls.filter((request) => bearer(request) === 'Bearer jaa_at_g2')).toHaveLength(6);
    expect(calls).toHaveLength(12);
    // The user is kept, the tokens are replaced.
    expect(await readSession()).toMatchObject({
      accessToken: 'jaa_at_g2',
      refreshToken: 'jaa_rt_g2',
      user: tokens('x').user,
    });
  });

  it('shares one refresh between separate clients (panel and worker) through the lock', async () => {
    await writeSession(tokens('g0'));
    // A server that accepts exactly one refresh, whoever presents it first.
    let refreshed = 0;
    fake.setHandler(async (request) => {
      if (request.url.pathname === '/v1/auth/refresh') {
        refreshed += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (refreshed > 1) return apiError(401, 'refresh_reuse_detected');
        const { user: _user, ...pair } = tokens('g1');
        return json(200, pair);
      }
      return bearer(request) === 'Bearer jaa_at_g1'
        ? json(200, { items: [] })
        : apiError(401, 'session_expired');
    });
    const panel = createApiClient();
    const worker = createApiClient();

    await Promise.all([
      panel.call('resumeList'),
      worker.call('resumeList'),
      panel.call('resumeList'),
      worker.call('resumeList'),
    ]);

    expect(refreshed).toBe(1);
    expect(await readSession()).toMatchObject({ accessToken: 'jaa_at_g1' });
  });

  it('retries only once: a second 401 ends the session instead of looping', async () => {
    await writeSession(tokens('g1'));
    fake.setHandler((request) => {
      if (request.url.pathname === '/v1/auth/refresh') {
        const { user: _user, ...pair } = tokens('g2');
        return json(200, pair);
      }
      return apiError(401, 'session_expired');
    });

    await expect(api.call('resumeList')).rejects.toMatchObject({ code: 'session_expired', status: 401 });

    expect(fake.to('/v1/resumes')).toHaveLength(2);
    expect(fake.to('/v1/auth/refresh')).toHaveLength(1);
    expect(await readSession()).toBeNull();
    expect(await readSessionEndReason()).toBe('expired');
  });

  it('reuses the same Idempotency-Key for the retry and a fresh one for the next call', async () => {
    await writeSession(tokens('g1'));
    fake.setHandler((request) => {
      if (request.url.pathname === '/v1/auth/refresh') {
        const { user: _user, ...pair } = tokens('g2');
        return json(200, pair);
      }
      return bearer(request) === 'Bearer jaa_at_g2'
        ? json(201, { id: 'run-1' })
        : apiError(401, 'session_expired');
    });

    await api.call('searchStart', { body: { titles: ['first'] } });
    await api.call('searchStart', { body: { titles: ['second'] } });

    const [first, retry, second] = fake.to('/v1/searches');
    const key = first?.headers.get('Idempotency-Key') ?? '';
    expect(key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(retry?.headers.get('Idempotency-Key')).toBe(key);
    expect(retry?.body).toEqual({ titles: ['first'] });
    expect(second?.headers.get('Idempotency-Key')).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(second?.headers.get('Idempotency-Key')).not.toBe(key);
  });

  it('lets the caller repeat an operation with the key of the earlier attempt', async () => {
    await writeSession(tokens('g1'));
    const idempotencyKey = newIdempotencyKey();
    fake.setHandler(() => {
      throw new TypeError('Failed to fetch');
    });
    await expect(api.call('searchStart', { body: { titles: ['x'] }, idempotencyKey })).rejects.toMatchObject({
      kind: 'network',
    });
    fake.setHandler(() => json(201, { id: 'run-1' }));
    await api.call('searchStart', { body: { titles: ['x'] }, idempotencyKey });

    expect(fake.to('/v1/searches').map((request) => request.headers.get('Idempotency-Key'))).toEqual([
      idempotencyKey,
      idempotencyKey,
    ]);
  });

  it('signs out on session_revoked without trying to refresh', async () => {
    await writeSession(tokens('g1'));
    fake.setHandler(() => apiError(401, 'session_revoked', 'This session was ended.'));

    await expect(api.call('resumeList')).rejects.toMatchObject({ code: 'session_revoked' });

    expect(fake.to('/v1/auth/refresh')).toHaveLength(0);
    expect(fake.to('/v1/resumes')).toHaveLength(1);
    expect(await readSession()).toBeNull();
    expect(await readSessionEndReason()).toBe('revoked');
  });

  it('signs out when the server detects refresh token reuse', async () => {
    await writeSession(tokens('g1'));
    fake.setHandler((request) =>
      request.url.pathname === '/v1/auth/refresh'
        ? apiError(401, 'refresh_reuse_detected')
        : apiError(401, 'session_expired'),
    );

    await expect(api.call('resumeList')).rejects.toMatchObject({ code: 'refresh_reuse_detected' });

    expect(fake.to('/v1/resumes')).toHaveLength(1);
    expect(await readSession()).toBeNull();
    expect(await readSessionEndReason()).toBe('revoked');
  });

  it('keeps the session when the refresh fails for a reason that is not about the session', async () => {
    await writeSession(tokens('g1'));
    fake.setHandler((request) =>
      request.url.pathname === '/v1/auth/refresh'
        ? apiError(503, 'service_unavailable')
        : apiError(401, 'session_expired'),
    );
    await expect(api.call('resumeList')).rejects.toMatchObject({ code: 'service_unavailable' });
    expect(await readSession()).toMatchObject({ accessToken: 'jaa_at_g1' });

    fake.setHandler((request) => {
      if (request.url.pathname === '/v1/auth/refresh') throw new TypeError('Failed to fetch');
      return apiError(401, 'session_expired');
    });
    await expect(api.call('resumeList')).rejects.toMatchObject({ kind: 'network' });
    expect(await readSession()).toMatchObject({ accessToken: 'jaa_at_g1' });
  });

  it('refreshes ahead of time when the access token is about to expire', async () => {
    const now = Date.parse('2026-12-06T10:00:00.000Z');
    await writeSession(tokens('g1', '2026-12-06T10:00:10.000Z'));
    fake.setHandler((request) => {
      if (request.url.pathname === '/v1/auth/refresh') {
        const { user: _user, ...pair } = tokens('g2');
        return json(200, pair);
      }
      return json(200, { items: [] });
    });
    const client = createApiClient({ now: () => now });

    await client.call('resumeList');

    expect(fake.requests.map((request) => request.url.pathname)).toEqual(['/v1/auth/refresh', '/v1/resumes']);
    expect(bearer(fake.requests[1]!)).toBe('Bearer jaa_at_g2');
  });

  describe('on a machine whose clock is wrong', () => {
    // The server's clock; its tokens live 15 minutes.
    const serverNow = Date.parse('2026-12-06T10:00:00.000Z');
    const LIFETIME_MS = 15 * 60_000;
    const refreshes = (): number => fake.to('/v1/auth/refresh').length;
    /** A server that hands out g2, g3… on each refresh, with or without a Date header. */
    const rotatingServer = (withDate: boolean): void => {
      let generation = 1;
      fake.setHandler((request) => {
        if (request.url.pathname !== '/v1/auth/refresh') return json(200, { items: [] });
        generation += 1;
        const expiry = new Date(serverNow + LIFETIME_MS).toISOString();
        const { user: _user, ...pair } = tokens(`g${generation}`, expiry);
        return json(200, pair, withDate ? { Date: new Date(serverNow).toUTCString() } : {});
      });
    };

    it.each([
      ['with the Date header of the answer', true],
      ['without one', false],
    ])(
      'does not refresh before every request when the clock runs 20 minutes fast (%s)',
      async (_name, withDate) => {
        // Every token the server issues already looks expired to this machine.
        let now = serverNow + 20 * 60_000;
        await writeSession(tokens('g1', new Date(serverNow + LIFETIME_MS).toISOString()));
        rotatingServer(withDate);
        const client = createApiClient({ now: () => now });

        for (let call = 0; call < 6; call += 1) {
          await client.call('resumeList');
          now += 3000;
        }

        // One refresh for the token of the sign-in, then none: not one per request.
        expect(refreshes()).toBe(1);
        expect(fake.to('/v1/resumes')).toHaveLength(6);
      },
    );

    it('still refreshes ahead of time, measured by how long the server says the token lives', async () => {
      let now = serverNow + 20 * 60_000;
      await writeSession(tokens('g1', new Date(serverNow + LIFETIME_MS).toISOString()));
      rotatingServer(true);
      const client = createApiClient({ now: () => now });
      await client.call('resumeList');
      expect(refreshes()).toBe(1);

      now += LIFETIME_MS - 60_000;
      await client.call('resumeList');
      expect(refreshes()).toBe(1);

      now += 45_000;
      await client.call('resumeList');
      expect(refreshes()).toBe(2);
      expect(bearer(fake.to('/v1/resumes').at(-1)!)).toBe('Bearer jaa_at_g3');
    });

    it('falls back on the 401 path when no refresh time can be trusted', async () => {
      const now = serverNow + 20 * 60_000;
      await writeSession(tokens('g1', new Date(serverNow + LIFETIME_MS).toISOString()));
      rotatingServer(false);
      const client = createApiClient({ now: () => now });
      await client.call('resumeList');
      expect(await readSession()).toMatchObject({ accessToken: 'jaa_at_g2', accessRefreshAt: null });

      // The token really expires: the server says so, one refresh, one retry.
      fake.setHandler((request) => {
        if (request.url.pathname === '/v1/auth/refresh') {
          const { user: _user, ...pair } = tokens('g9');
          return json(200, pair);
        }
        return bearer(request) === 'Bearer jaa_at_g9'
          ? json(200, { items: [] })
          : apiError(401, 'session_expired');
      });
      await client.call('resumeList');
      expect(await readSession()).toMatchObject({ accessToken: 'jaa_at_g9' });
    });
  });

  describe('a refresh that finishes after sign-out', () => {
    it('does not write the session back', async () => {
      await writeSession(tokens('g1'));
      fake.setHandler(async (request) => {
        if (request.url.pathname === '/v1/auth/refresh') {
          // The user signs out while the refresh is on its way.
          await clearSession('signed_out');
          const { user: _user, ...pair } = tokens('g2');
          return json(200, pair);
        }
        return apiError(401, 'session_expired');
      });

      await expect(api.call('resumeList')).rejects.toMatchObject({ code: 'unauthenticated' });

      expect(await readSession()).toBeNull();
      expect(await readSessionEndReason()).toBe('signed_out');
      // Nothing was retried with a token of the session that was ended.
      expect(fake.to('/v1/resumes')).toHaveLength(1);
    });

    it('does not turn the sign-out into "your session was ended" when the server then refuses the token', async () => {
      await writeSession(tokens('g1'));
      fake.setHandler(async (request) => {
        if (request.url.pathname === '/v1/auth/refresh') {
          await clearSession('signed_out');
          return apiError(401, 'session_revoked');
        }
        return apiError(401, 'session_expired');
      });

      await expect(api.call('resumeList')).rejects.toBeInstanceOf(ApiError);

      expect(await readSession()).toBeNull();
      expect(await readSessionEndReason()).toBe('signed_out');
    });

    it('does not replace the session of a sign-in that happened in the meantime', async () => {
      await writeSession(tokens('g1'));
      fake.setHandler(async (request) => {
        if (request.url.pathname === '/v1/auth/refresh') {
          await clearSession('signed_out');
          await writeSession(tokens('other'));
          const { user: _user, ...pair } = tokens('g2');
          return json(200, pair);
        }
        return apiError(401, 'session_expired');
      });

      await expect(api.call('resumeList')).rejects.toMatchObject({ code: 'unauthenticated' });
      expect(await readSession()).toMatchObject({
        accessToken: 'jaa_at_other',
        refreshToken: 'jaa_rt_other',
      });
    });
  });
});

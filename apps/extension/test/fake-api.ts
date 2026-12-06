// A fake `fetch` for the API origin: the test supplies one handler, every request is recorded.
import { vi } from 'vitest';

export interface RecordedRequest {
  method: string;
  /** path + query */
  path: string;
  url: URL;
  headers: Headers;
  /** parsed JSON body, the FormData, or undefined */
  body: unknown;
  init: RequestInit;
}

export type Handler = (request: RecordedRequest) => Response | Promise<Response>;

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function apiError(
  status: number,
  code: string,
  message = 'Something was refused.',
  extra: object = {},
): Response {
  return json(status, { error: { code, message, requestId: 'req_test_1', ...extra } });
}

export function tokens(suffix: string, accessExpiresAt = '2099-01-01T00:00:00.000Z') {
  return {
    accessToken: `jaa_at_${suffix}`,
    accessExpiresAt,
    refreshToken: `jaa_rt_${suffix}`,
    refreshExpiresAt: '2099-01-01T08:00:00.000Z',
    user: {
      id: '5f0c1f0e-5d1c-4d5b-9d53-0d7f3c1f8a01',
      email: 'asha.verma@example.com',
      displayName: 'Asha Verma',
    },
  };
}

export function createFakeApi(handler: Handler) {
  const requests: RecordedRequest[] = [];
  let current = handler;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    let body: unknown;
    if (typeof init.body === 'string') body = JSON.parse(init.body) as unknown;
    else if (init.body !== undefined && init.body !== null) body = init.body;
    const request: RecordedRequest = {
      method: init.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      url,
      headers: new Headers(init.headers),
      body,
      init,
    };
    requests.push(request);
    return current(request);
  });
  return {
    fetch: fetchMock as unknown as typeof fetch,
    requests,
    to: (path: string): RecordedRequest[] => requests.filter((request) => request.url.pathname === path),
    setHandler: (next: Handler): void => {
      current = next;
    },
  };
}

export type FakeApi = ReturnType<typeof createFakeApi>;

/** Installs the fake as the global fetch (removed again after the test by `unstubGlobals`). */
export function installFakeApi(handler: Handler): FakeApi {
  const fake = createFakeApi(handler);
  vi.stubGlobal('fetch', fake.fetch);
  return fake;
}

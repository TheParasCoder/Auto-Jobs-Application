import { createServer as createTcpServer } from 'node:net';
import type { AddressInfo, Server as TcpServer } from 'node:net';

import { FakeClock } from '@jaa/platform';
import { afterEach, describe, expect, it } from 'vitest';

import { createProviderHttp, normalizeEtag } from './provider-http';
import type { ProviderHttpOptions } from './provider-http';
import type { Sleep } from './sleep';
import { sendJson, startScriptedServer } from './testing/scripted-server';
import type { ScriptedServer } from './testing/scripted-server';

const servers: ScriptedServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function scripted(...args: Parameters<typeof startScriptedServer>): Promise<ScriptedServer> {
  const server = await startScriptedServer(...args);
  servers.push(server);
  return server;
}

function client(server: ScriptedServer, overrides: Partial<ProviderHttpOptions> = {}) {
  const clock = new FakeClock('2026-12-06T10:00:00.000Z');
  const sleeps: number[] = [];
  const sleep: Sleep = (ms) => {
    sleeps.push(ms);
    clock.advance(ms);
    return Promise.resolve();
  };
  const http = createProviderHttp({
    allowHosts: [server.host],
    allowLoopbackHttp: true,
    timeoutMs: 5_000,
    maxBytes: 100_000,
    rateLimit: { perSecond: 100, burst: 100 },
    maxConcurrent: 4,
    retries: 2,
    clock,
    sleep,
    random: () => 1,
    ...overrides,
  });
  return { http, clock, sleeps };
}

describe('createProviderHttp', () => {
  it('returns a 2xx answer as a typed ok outcome with JSON access and the validator', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 200, { jobs: [1, 2] }, { etag: 'W/"v1"' }));
    const { http } = client(server);
    const outcome = await http.get(`${server.url}/boards/acme?content=true`, {
      headers: { accept: 'application/json' },
    });
    expect(outcome).toMatchObject({
      kind: 'ok',
      status: 200,
      etag: 'W/"v1"',
      contentType: 'application/json',
      attempts: 1,
    });
    if (outcome.kind !== 'ok') throw new Error('expected ok');
    expect(outcome.json()).toEqual({ ok: true, value: { jobs: [1, 2] } });
    expect(server.hits[0]?.headers['accept']).toBe('application/json');
    expect(server.hits[0]?.headers['cookie']).toBeUndefined();
    expect(server.hits[0]?.headers['if-none-match']).toBeUndefined();
  });

  it('reports a body that is not JSON instead of throwing', async () => {
    const server = await scripted((_hit, res) => {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<html>maintenance</html>');
    });
    const outcome = await client(server).http.get(`${server.url}/x`);
    if (outcome.kind !== 'ok') throw new Error('expected ok');
    expect(outcome.contentType).toBe('text/html');
    expect(outcome.json()).toEqual({ ok: false });
    expect(outcome.text()).toContain('maintenance');
  });

  it('sends If-None-Match and maps 304 to not_modified', async () => {
    const server = await scripted((hit, res) => {
      if (hit.headers['if-none-match'] === 'W/"v1"') res.writeHead(304, { etag: 'W/"v1"' }).end();
      else sendJson(res, 200, [], { etag: 'W/"v2"' });
    });
    const { http } = client(server);
    expect(await http.get(`${server.url}/x`, { etag: 'W/"v1"' })).toEqual({
      kind: 'not_modified',
      etag: 'W/"v1"',
      attempts: 1,
    });
    expect(await http.get(`${server.url}/x`, { etag: 'W/"old"' })).toMatchObject({
      kind: 'ok',
      etag: 'W/"v2"',
    });
  });

  it('never sends or stores a validator that is not a well-formed entity tag', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 200, [], { etag: 'not quoted' }));
    const { http } = client(server);
    const outcome = await http.get(`${server.url}/x`, { etag: 'W/"a"\r\nx-injected: 1' });
    expect(outcome).toMatchObject({ kind: 'ok', etag: null });
    expect(server.hits[0]?.headers['if-none-match']).toBeUndefined();
    expect(server.hits[0]?.headers['x-injected']).toBeUndefined();
    expect(normalizeEtag('"abc"')).toBe('"abc"');
    expect(normalizeEtag(' W/"abc" ')).toBe('W/"abc"');
    expect(normalizeEtag('abc')).toBeNull();
    expect(normalizeEtag(`"${'a'.repeat(300)}"`)).toBeNull();
    expect(normalizeEtag(null)).toBeNull();
  });

  it('treats a 304 nobody asked for as an error status', async () => {
    const server = await scripted((_hit, res) => res.writeHead(304).end());
    expect(await client(server).http.get(`${server.url}/x`)).toMatchObject({
      kind: 'http_error',
      status: 304,
    });
  });

  it('retries 5xx with exponential backoff and then succeeds', async () => {
    const server = await scripted((_hit, res, index) => {
      if (index < 2) sendJson(res, 503, { error: 'Service Unavailable' });
      else sendJson(res, 200, { ok: true });
    });
    const { http, sleeps } = client(server);
    const outcome = await http.get(`${server.url}/x`);
    expect(outcome).toMatchObject({ kind: 'ok', attempts: 3 });
    expect(server.hits).toHaveLength(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  it('gives up after the configured retries and reports the last status', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 502, {}));
    const { http, sleeps } = client(server, {
      retries: 3,
      random: () => 0,
      backoff: { baseMs: 100, maxMs: 300 },
    });
    const outcome = await http.get(`${server.url}/x`);
    expect(outcome).toMatchObject({ kind: 'http_error', status: 502, attempts: 4, retryAfterSeconds: null });
    expect(server.hits).toHaveLength(4);
    // Jitter floor is half the window; the window is capped at maxMs.
    expect(sleeps).toEqual([50, 100, 150]);
  });

  it('honours Retry-After when it fits the bound', async () => {
    const server = await scripted((_hit, res, index) => {
      if (index === 0) sendJson(res, 429, {}, { 'retry-after': '3' });
      else sendJson(res, 200, {});
    });
    const { http, sleeps } = client(server);
    expect(await http.get(`${server.url}/x`)).toMatchObject({ kind: 'ok', attempts: 2 });
    expect(sleeps).toEqual([3000]);
  });

  it('stops instead of waiting when Retry-After is longer than the bound', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 429, {}, { 'retry-after': '120' }));
    const { http, sleeps } = client(server);
    expect(await http.get(`${server.url}/x`)).toMatchObject({
      kind: 'http_error',
      status: 429,
      retryAfterSeconds: 120,
      attempts: 1,
    });
    expect(sleeps).toEqual([]);
  });

  it('reads an HTTP-date Retry-After against the injected clock', async () => {
    const server = await scripted((_hit, res) =>
      sendJson(res, 503, {}, { 'retry-after': 'Sun, 06 Dec 2026 10:10:00 GMT' }),
    );
    const outcome = await client(server).http.get(`${server.url}/x`);
    expect(outcome).toMatchObject({ kind: 'http_error', retryAfterSeconds: 600, attempts: 1 });
  });

  it('does not retry client errors', async () => {
    const server = await scripted((_hit, res) => {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found');
    });
    const { http, sleeps } = client(server);
    const outcome = await http.get(`${server.url}/x`);
    expect(outcome).toMatchObject({ kind: 'http_error', status: 404, attempts: 1 });
    if (outcome.kind !== 'http_error') throw new Error('expected http_error');
    expect(outcome.text()).toBe('Not Found');
    expect(outcome.json()).toEqual({ ok: false });
    expect(sleeps).toEqual([]);
  });

  it('never retries a write unless the request asks for it', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 503, {}));
    const { http } = client(server);
    const outcome = await http.request({
      url: `${server.url}/applications`,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'k-1' },
      body: '{"a":1}',
    });
    expect(outcome).toMatchObject({ kind: 'http_error', status: 503, attempts: 1 });
    expect(server.hits).toHaveLength(1);
    expect(server.hits[0]).toMatchObject({ method: 'POST', body: '{"a":1}' });
    await http.request({ url: `${server.url}/applications`, method: 'POST', body: '{}', retries: 1 });
    expect(server.hits).toHaveLength(3);
  });

  it('never follows a redirect', async () => {
    const server = await scripted((hit, res) => {
      if (hit.url === '/start') res.writeHead(302, { location: '/elsewhere' }).end();
      else sendJson(res, 200, { reached: true });
    });
    const { http } = client(server);
    expect(await http.get(`${server.url}/start`)).toMatchObject({
      kind: 'failed',
      code: 'redirect',
      attempts: 1,
    });
    expect(server.hits.map((hit) => hit.url)).toEqual(['/start']);
  });

  it('refuses a redirect to another host as well', async () => {
    const other = await scripted((_hit, res) => sendJson(res, 200, { secret: true }));
    const server = await scripted((_hit, res) =>
      res.writeHead(307, { location: `${other.url}/internal` }).end(),
    );
    expect(await client(server).http.get(`${server.url}/start`)).toMatchObject({
      kind: 'failed',
      code: 'redirect',
    });
    expect(other.hits).toHaveLength(0);
  });

  it('stops reading a response that is larger than the cap', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 200, { blob: 'x'.repeat(50_000) }));
    const { http } = client(server, { maxBytes: 1_000 });
    expect(await http.get(`${server.url}/x`)).toMatchObject({
      kind: 'failed',
      code: 'too_large',
      attempts: 1,
    });
    expect(await http.get(`${server.url}/x`, { maxBytes: 80_000 })).toMatchObject({ kind: 'ok' });
  });

  it('reports a timeout once, without retrying', async () => {
    const server = await scripted(() => {
      // Never answers.
    });
    const { http, sleeps } = client(server, { timeoutMs: 60 });
    expect(await http.get(`${server.url}/x`)).toMatchObject({
      kind: 'failed',
      code: 'timeout',
      sent: true,
      attempts: 1,
    });
    expect(server.hits).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('refuses hosts outside the allowlist before anything is sent', async () => {
    const other = await scripted((_hit, res) => sendJson(res, 200, {}));
    const server = await scripted((_hit, res) => sendJson(res, 200, {}));
    const { http } = client(server);
    for (const url of [
      `${other.url}/x`,
      'https://example.com/x',
      'http://169.254.169.254/latest/meta-data',
      `http://user:pw@${server.host}/x`,
      'file:///etc/passwd',
      'not a url',
    ]) {
      expect(await http.get(url)).toMatchObject({
        kind: 'failed',
        code: 'blocked',
        sent: false,
        attempts: 1,
      });
    }
    expect(other.hits).toHaveLength(0);
    expect(server.hits).toHaveLength(0);
  });

  it('refuses plain http to a loopback fixture when that is not enabled', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 200, {}));
    const { http } = client(server, { allowLoopbackHttp: false });
    expect(await http.get(`${server.url}/x`)).toMatchObject({ kind: 'failed', code: 'blocked', sent: false });
    expect(server.hits).toHaveLength(0);
  });

  it('retries a refused connection and reports that nothing was sent', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 200, {}));
    const { http, sleeps } = client(server);
    await server.close();
    const outcome = await http.get(`${server.url}/x`);
    expect(outcome).toMatchObject({ kind: 'failed', code: 'network', sent: false, attempts: 3 });
    expect(sleeps).toHaveLength(2);
  });

  it('reports nothing sent when the TLS handshake never completes', async () => {
    // A plain-http server addressed over https: a connection opens, the handshake fails, and no
    // byte of the request can have been written. An error name alone used to make this "sent".
    const server = await scripted((_hit, res) => sendJson(res, 200, {}));
    const { http } = client(server, { retries: 0 });
    const outcome = await http.request({
      url: `https://${server.host}/applications`,
      method: 'POST',
      body: '{"a":1}',
    });
    expect(outcome).toMatchObject({ kind: 'failed', code: 'network', sent: false, attempts: 1 });
    expect(server.hits).toHaveLength(0);
  });

  it('reports that the request may have arrived when the connection is cut after it was written', async () => {
    const received: string[] = [];
    const raw: TcpServer = createTcpServer((socket) => {
      socket.on('error', () => undefined);
      socket.once('data', (chunk: Buffer) => {
        received.push(chunk.toString('utf8'));
        socket.destroy();
      });
    });
    const port = await new Promise<number>((resolve) => {
      raw.listen(0, '127.0.0.1', () => resolve((raw.address() as AddressInfo).port));
    });
    try {
      const http = createProviderHttp({
        allowHosts: [`127.0.0.1:${port}`],
        allowLoopbackHttp: true,
        timeoutMs: 5_000,
        maxBytes: 1_000,
        rateLimit: { perSecond: 100, burst: 100 },
        maxConcurrent: 1,
        retries: 0,
        sleep: () => Promise.resolve(),
      });
      const outcome = await http.request({
        url: `http://127.0.0.1:${port}/applications`,
        method: 'POST',
        body: '{"a":1}',
      });
      expect(outcome).toMatchObject({ kind: 'failed', code: 'network', sent: true, attempts: 1 });
      expect(received.join('')).toContain('POST /applications');
    } finally {
      await new Promise<void>((resolve) => raw.close(() => resolve()));
    }
  });

  it('stays "may have been sent" once any attempt had a connection, even if a later one is refused', async () => {
    // First attempt: the server answers 503. Then it goes away, so the retry is refused.
    let closing: Promise<void> | undefined;
    const server = await scripted((_hit, res) => {
      res.once('finish', () => {
        closing = server.close();
      });
      sendJson(res, 503, {});
    });
    const { http } = client(server, { retries: 1 });
    const outcome = await http.get(`${server.url}/x`);
    await closing;
    expect(outcome).toMatchObject({ kind: 'failed', code: 'network', sent: true, attempts: 2 });
  });

  it('reaches a private-network name over http only through a trusted internal origin', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 200, { reached: true }));
    const port = server.host.split(':')[1] ?? '';
    const url = `http://localhost:${port}/feeds/greenhouse`;
    const options = { allowHosts: [`localhost:${port}`], allowLoopbackHttp: false };
    // What the staging stack got for http://fixtures:8790 before the option existed.
    expect(await client(server, options).http.get(url)).toMatchObject({
      kind: 'failed',
      code: 'blocked',
      sent: false,
      detail: 'scheme_not_allowed',
    });
    expect(server.hits).toHaveLength(0);
    const trusted = client(server, { ...options, trustedInternalOrigins: [`http://localhost:${port}`] });
    expect(await trusted.http.get(url)).toMatchObject({ kind: 'ok', status: 200 });
    expect(server.hits).toHaveLength(1);
    // The allowance is for that exact origin: another port stays refused, and so does a public name.
    const elsewhere = client(server, { ...options, trustedInternalOrigins: ['http://localhost:1'] });
    expect(await elsewhere.http.get(url)).toMatchObject({ kind: 'failed', code: 'blocked', sent: false });
    const publicName = client(server, {
      allowHosts: ['fixtures.example.org'],
      allowLoopbackHttp: false,
      trustedInternalOrigins: ['http://fixtures.example.org'],
    });
    expect(await publicName.http.get('http://fixtures.example.org/feeds')).toMatchObject({
      kind: 'failed',
      code: 'blocked',
      sent: false,
    });
    expect(server.hits).toHaveLength(1);
  });

  it('waits for the rate limit in real time by default, whatever object the clock is', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 200, {}));
    // A clock that reads the wall clock but is not the `systemClock` object, and no `sleep`: this
    // combination used to switch every pause off without a word.
    const http = createProviderHttp({
      allowHosts: [server.host],
      allowLoopbackHttp: true,
      timeoutMs: 5_000,
      maxBytes: 100_000,
      rateLimit: { perSecond: 20, burst: 1 },
      maxConcurrent: 4,
      retries: 0,
      clock: { now: () => new Date() },
    });
    const startedAt = performance.now();
    for (let i = 0; i < 4; i += 1) await http.get(`${server.url}/x`);
    // Three waits of 50 ms.
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(120);
    expect(server.hits).toHaveLength(4);
  });

  it('pauses between retries in real time by default, also on a clock that stands still', async () => {
    const server = await scripted((_hit, res, index) => sendJson(res, index < 2 ? 503 : 200, {}));
    const http = createProviderHttp({
      allowHosts: [server.host],
      allowLoopbackHttp: true,
      timeoutMs: 5_000,
      maxBytes: 100_000,
      rateLimit: { perSecond: 1000, burst: 1000 },
      maxConcurrent: 1,
      retries: 2,
      backoff: { baseMs: 60, maxMs: 60 },
      random: () => 1,
      clock: new FakeClock('2026-12-06T10:00:00.000Z'),
    });
    const startedAt = performance.now();
    expect(await http.get(`${server.url}/x`)).toMatchObject({ kind: 'ok', attempts: 3 });
    // Two pauses of 60 ms.
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(100);
  });

  it('bounds concurrency without any clock or sleep being passed', async () => {
    let inFlight = 0;
    let peak = 0;
    const server = await scripted((_hit, res) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      setTimeout(() => {
        inFlight -= 1;
        sendJson(res, 200, {});
      }, 10);
    });
    const http = createProviderHttp({
      allowHosts: [server.host],
      allowLoopbackHttp: true,
      timeoutMs: 5_000,
      maxBytes: 100_000,
      rateLimit: { perSecond: 1000, burst: 1000 },
      maxConcurrent: 1,
      retries: 0,
    });
    await Promise.all(Array.from({ length: 6 }, () => http.get(`${server.url}/x`)));
    expect(peak).toBe(1);
  });

  it('rejects a header outside the allowlist as an invalid request', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 200, {}));
    const outcome = await client(server).http.get(`${server.url}/x`, { headers: { cookie: 'a=b' } });
    expect(outcome).toMatchObject({ kind: 'failed', code: 'invalid_request', sent: false });
    expect(server.hits).toHaveLength(0);
  });

  it('spaces requests with the token bucket and counts retries against it', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 200, {}));
    const { http, sleeps, clock } = client(server, { rateLimit: { perSecond: 2, burst: 2 } });
    const started = clock.now().getTime();
    for (let i = 0; i < 6; i += 1) await http.get(`${server.url}/x`);
    expect(server.hits).toHaveLength(6);
    expect(sleeps).toEqual([500, 500, 500, 500]);
    expect(clock.now().getTime() - started).toBe(2000);
  });

  it('holds back retries with the same rate limit', async () => {
    const server = await scripted((_hit, res) => sendJson(res, 500, {}));
    const { http, sleeps } = client(server, {
      rateLimit: { perSecond: 1, burst: 1 },
      backoff: { baseMs: 10, maxMs: 10 },
    });
    await http.get(`${server.url}/x`);
    // Per retry: the backoff pause (10 ms), then the wait for a token (the rest of the second).
    expect(sleeps).toEqual([10, 990, 10, 990]);
  });

  it('bounds the number of requests in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const server = await scripted((_hit, res) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      setTimeout(() => {
        inFlight -= 1;
        sendJson(res, 200, {});
      }, 25);
    });
    const { http } = client(server, { maxConcurrent: 2 });
    const outcomes = await Promise.all(Array.from({ length: 7 }, () => http.get(`${server.url}/x`)));
    expect(outcomes.every((outcome) => outcome.kind === 'ok')).toBe(true);
    expect(peak).toBe(2);
  });

  it('reports an abort, before and during a request', async () => {
    const server = await scripted(() => {
      // Never answers.
    });
    const { http } = client(server);
    expect(await http.get(`${server.url}/x`, { signal: AbortSignal.abort() })).toEqual({
      kind: 'failed',
      code: 'aborted',
      sent: false,
      detail: 'aborted',
      attempts: 0,
    });
    expect(server.hits).toHaveLength(0);
    const controller = new AbortController();
    const pending = http.get(`${server.url}/x`, { signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    expect(await pending).toMatchObject({ kind: 'failed', code: 'aborted', sent: true, attempts: 1 });
  });

  it('rejects unusable client options up front', () => {
    const base: ProviderHttpOptions = {
      allowHosts: ['api.example.org'],
      allowLoopbackHttp: false,
      timeoutMs: 1000,
      maxBytes: 1000,
      rateLimit: { perSecond: 1, burst: 1 },
      maxConcurrent: 1,
      retries: 1,
      clock: new FakeClock(),
    };
    expect(() => createProviderHttp({ ...base, retries: 99 })).toThrow(RangeError);
    expect(() => createProviderHttp({ ...base, allowHosts: [] })).toThrow(RangeError);
    expect(() => createProviderHttp({ ...base, maxConcurrent: 0 })).toThrow(RangeError);
    expect(() => createProviderHttp({ ...base, rateLimit: { perSecond: 0, burst: 1 } })).toThrow(RangeError);
    expect(() => createProviderHttp({ ...base, backoff: { baseMs: 10, maxMs: 1 } })).toThrow(RangeError);
    // Outside the limits of the hardened fetch: every single request would fail.
    expect(() => createProviderHttp({ ...base, timeoutMs: 120_001 })).toThrow(RangeError);
    expect(() => createProviderHttp({ ...base, timeoutMs: 0 })).toThrow(RangeError);
    expect(() => createProviderHttp({ ...base, maxBytes: 0 })).toThrow(RangeError);
    // Neither a clock nor a sleep is required: the defaults are the system clock and a real timer.
    const { clock, ...withoutClock } = base;
    expect(clock).toBeDefined();
    expect(() => createProviderHttp(withoutClock)).not.toThrow();
  });
});

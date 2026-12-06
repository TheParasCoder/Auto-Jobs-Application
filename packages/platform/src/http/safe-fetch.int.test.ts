import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import type { AddressInfo, Server as TcpServer } from 'node:net';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assertSafeUrl, guardedLookup, isPublicAddress, safeFetch, SafeFetchError } from './safe-fetch';
import type { SafeFetchErrorCode, SafeFetchOptions } from './safe-fetch';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

let server: Server;
let other: Server;
let port = 0;
let otherPort = 0;
const seen: Seen[] = [];
const otherSeen: Seen[] = [];

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req
      .on('data', (chunk: Buffer) => chunks.push(chunk))
      .on('end', () => resolve(Buffer.concat(chunks).toString()));
  });
}

function json(
  res: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(value));
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://local');
  seen.push({
    method: req.method ?? '',
    url: req.url ?? '',
    headers: req.headers,
    body: await readBody(req),
  });
  switch (url.pathname) {
    case '/json':
      return json(res, 200, { ok: true, items: [1, 2, 3] }, { 'set-cookie': 'sid=abc', etag: 'W/"1"' });
    case '/echo':
      return json(res, 200, seen.at(-1));
    case '/not-json':
      res.writeHead(200, { 'content-type': 'text/html' });
      return void res.end('<html>');
    case '/status':
      return json(res, Number(url.searchParams.get('code') ?? 500), { error: 'nope' });
    case '/gzip':
      res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'application/json' });
      return void res.end(gzipSync(JSON.stringify({ zipped: true })));
    case '/br-bomb':
      res.writeHead(200, { 'content-encoding': 'br' });
      return void res.end(
        brotliCompressSync(Buffer.alloc(4 * 1024 * 1024), {
          params: { [constants.BROTLI_PARAM_QUALITY]: 1 },
        }),
      );
    case '/big-declared':
      res.writeHead(200, { 'content-length': String(5_000_000) });
      return void res.end(Buffer.alloc(5_000_000));
    case '/big-chunked': {
      // No Content-Length: the cap must be enforced while streaming. The server would send 64 MB.
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      let sent = 0;
      const chunk = Buffer.alloc(64 * 1024, 0x61);
      const pump = (): void => {
        while (sent < 1024) {
          sent += 1;
          if (!res.write(chunk)) return void res.once('drain', pump);
        }
        res.end();
      };
      res.on('close', () => {
        sent = Number.MAX_SAFE_INTEGER;
      });
      return pump();
    }
    case '/slow':
      // Never answers; the client must give up.
      return;
    case '/slow-body':
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('partial');
      return;
    case '/redirect': {
      const to = url.searchParams.get('to') ?? '/json';
      res.writeHead(Number(url.searchParams.get('code') ?? 302), { location: to });
      return void res.end();
    }
    case '/loop':
      res.writeHead(302, { location: `/loop?n=${Number(url.searchParams.get('n') ?? 0) + 1}` });
      return void res.end();
    case '/hops': {
      const left = Number(url.searchParams.get('left') ?? 0);
      res.writeHead(302, { location: left > 0 ? `/hops?left=${left - 1}` : '/json' });
      return void res.end();
    }
    default:
      return json(res, 404, { error: 'not_found' });
  }
}

function listen(target: Server): Promise<number> {
  return new Promise((resolve) => {
    target.listen(0, '127.0.0.1', () => resolve((target.address() as AddressInfo).port));
  });
}

function close(target: Server): Promise<void> {
  return new Promise((resolve) => {
    target.close(() => resolve());
    target.closeAllConnections();
  });
}

beforeAll(async () => {
  server = createServer((req, res) => void handle(req, res));
  other = createServer((req, res) => {
    void readBody(req).then((body) => {
      otherSeen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      json(res, 200, { other: true });
    });
  });
  port = await listen(server);
  otherPort = await listen(other);
});

afterAll(async () => {
  await close(server);
  await close(other);
});

const local = (path: string): string => `http://127.0.0.1:${port}${path}`;
const loopback = (extra: Partial<SafeFetchOptions> = {}): SafeFetchOptions => ({
  allowedHosts: ['127.0.0.1'],
  allowLoopbackHttp: true,
  timeoutMs: 5_000,
  ...extra,
});

async function rejection(promise: Promise<unknown>): Promise<SafeFetchError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SafeFetchError) return error;
    throw error;
  }
  throw new Error('expected a SafeFetchError');
}

async function code(promise: Promise<unknown>): Promise<SafeFetchErrorCode> {
  return (await rejection(promise)).code;
}

describe('safeFetch: a permitted request', () => {
  it('returns status, headers, bytes and a json() helper, and sends no cookies', async () => {
    const response = await safeFetch(local('/json'), loopback({ headers: { Accept: 'application/json' } }));
    expect(response.status).toBe(200);
    expect(response.ok).toBe(true);
    expect(response.headers['content-type']).toBe('application/json');
    expect(response.headers['etag']).toBe('W/"1"');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.bytes).toBeInstanceOf(Uint8Array);
    expect(response.json()).toEqual({ ok: true, items: [1, 2, 3] });
    expect(response.redirects).toBe(0);
    const request = seen.at(-1);
    expect(request?.headers.cookie).toBeUndefined();
    expect(request?.headers.accept).toBe('application/json');
    expect(request?.headers['user-agent']).toBe('JobApplicationAssistant/1.0');

    // A second call still carries no cookie although the server tried to set one.
    await safeFetch(local('/json'), loopback());
    expect(seen.at(-1)?.headers.cookie).toBeUndefined();
  });

  it('posts a body with allowlisted headers', async () => {
    const response = await safeFetch(
      local('/echo'),
      loopback({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer tenant-key',
          'Idempotency-Key': 'k-1',
        },
        body: JSON.stringify({ a: 1 }),
      }),
    );
    expect(response.json()).toMatchObject({
      method: 'POST',
      body: '{"a":1}',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer tenant-key',
        'idempotency-key': 'k-1',
        'content-length': '7',
      },
    });
  });

  it('resolves for error statuses and decodes gzip', async () => {
    const missing = await safeFetch(local('/status?code=404'), loopback());
    expect(missing.status).toBe(404);
    expect(missing.ok).toBe(false);
    expect((await safeFetch(local('/gzip'), loopback())).json()).toEqual({ zipped: true });
  });

  it('throws invalid_json for a body that is not JSON', async () => {
    const response = await safeFetch(local('/not-json'), loopback());
    expect(response.text()).toBe('<html>');
    expect(() => response.json()).toThrow(SafeFetchError);
  });

  it('follows redirects inside the allowlist, up to the cap', async () => {
    const response = await safeFetch(local('/hops?left=2'), loopback({ maxRedirects: 3 }));
    expect(response.status).toBe(200);
    expect(response.redirects).toBe(3);
  });

  it('turns a POST into a GET on 303 and keeps it on 307', async () => {
    const options = loopback({ method: 'POST', body: 'payload', headers: { 'content-type': 'text/plain' } });
    const see = await safeFetch(local('/redirect?code=303&to=/echo'), options);
    expect(see.json()).toMatchObject({ method: 'GET', body: '' });
    const keep = await safeFetch(local('/redirect?code=307&to=/echo'), options);
    expect(keep.json()).toMatchObject({ method: 'POST', body: 'payload' });
  });
});

describe('safeFetch: rejections', () => {
  it('rejects a host that is not in the allowlist', async () => {
    expect(await code(safeFetch(local('/json'), loopback({ allowedHosts: ['localhost'] })))).toBe(
      'host_not_allowed',
    );
    expect(await code(safeFetch(local('/json'), loopback({ allowedHosts: [] })))).toBe('host_not_allowed');
    expect(await code(safeFetch('https://api.example.org/x', { allowedHosts: ['boards.example.org'] }))).toBe(
      'host_not_allowed',
    );
    // A sub-domain or a look-alike is a different host.
    expect(
      await code(safeFetch('https://evil.boards.example.org/x', { allowedHosts: ['boards.example.org'] })),
    ).toBe('host_not_allowed');
    expect(
      await code(safeFetch('https://boards.example.org.evil.io/x', { allowedHosts: ['boards.example.org'] })),
    ).toBe('host_not_allowed');
    // A non-default port needs an explicit entry.
    expect(
      await code(safeFetch('https://boards.example.org:8443/x', { allowedHosts: ['boards.example.org'] })),
    ).toBe('host_not_allowed');
    expect(
      await code(safeFetch(local('/json'), loopback({ allowedHosts: [`127.0.0.1:${otherPort}`] }))),
    ).toBe('host_not_allowed');
  });

  it('rejects a redirect to a host that is not in the allowlist, without contacting it', async () => {
    const before = otherSeen.length;
    const target = encodeURIComponent(`http://localhost:${otherPort}/steal`);
    expect(await code(safeFetch(local(`/redirect?to=${target}`), loopback()))).toBe('host_not_allowed');
    // Same host, other port: allowed only because loopback entries match any port.
    const samePort = encodeURIComponent(`http://127.0.0.1:${otherPort}/ok`);
    expect(
      await code(
        safeFetch(local(`/redirect?to=${samePort}`), loopback({ allowedHosts: [`127.0.0.1:${port}`] })),
      ),
    ).toBe('host_not_allowed');
    expect(otherSeen.length).toBe(before);
    const external = encodeURIComponent('https://example.org/');
    expect(await code(safeFetch(local(`/redirect?to=${external}`), loopback()))).toBe('host_not_allowed');
    const scheme = encodeURIComponent('file:///etc/passwd');
    expect(await code(safeFetch(local(`/redirect?to=${scheme}`), loopback()))).toBe('scheme_not_allowed');
  });

  it('drops credentials when a redirect leaves the origin', async () => {
    const target = encodeURIComponent(`http://127.0.0.1:${otherPort}/next`);
    const response = await safeFetch(
      local(`/redirect?code=307&to=${target}`),
      loopback({
        headers: { authorization: 'Bearer tenant-key', 'x-api-key': 'k', accept: 'application/json' },
      }),
    );
    expect(response.json()).toEqual({ other: true });
    const request = otherSeen.at(-1);
    expect(request?.headers.authorization).toBeUndefined();
    expect(request?.headers['x-api-key']).toBeUndefined();
    expect(request?.headers.accept).toBe('application/json');
  });

  it('caps a redirect loop', async () => {
    const before = seen.length;
    expect(await code(safeFetch(local('/loop'), loopback({ maxRedirects: 3 })))).toBe('too_many_redirects');
    expect(seen.length - before).toBe(4);
    expect(await code(safeFetch(local('/redirect'), loopback({ maxRedirects: 0 })))).toBe(
      'too_many_redirects',
    );
  });

  it('aborts an oversized body: declared, streamed and compressed', async () => {
    expect(await code(safeFetch(local('/big-declared'), loopback({ maxResponseBytes: 1_000_000 })))).toBe(
      'response_too_large',
    );
    const started = performance.now();
    expect(await code(safeFetch(local('/big-chunked'), loopback({ maxResponseBytes: 200_000 })))).toBe(
      'response_too_large',
    );
    // 64 MB were on offer; stopping early is the point.
    expect(performance.now() - started).toBeLessThan(4_000);
    expect(await code(safeFetch(local('/br-bomb'), loopback({ maxResponseBytes: 100_000 })))).toBe(
      'response_too_large',
    );
  });

  it('times out a slow response and a stalled body', async () => {
    expect(await code(safeFetch(local('/slow'), loopback({ timeoutMs: 150 })))).toBe('timeout');
    expect(await code(safeFetch(local('/slow-body'), loopback({ timeoutMs: 150 })))).toBe('timeout');
  });

  it('honours a caller abort signal', async () => {
    const controller = new AbortController();
    const pending = safeFetch(local('/slow'), loopback({ signal: controller.signal }));
    controller.abort();
    expect(await code(pending)).toBe('aborted');
    expect(await code(safeFetch(local('/json'), loopback({ signal: AbortSignal.abort() })))).toBe('aborted');
  });

  it('rejects non-https URLs', async () => {
    expect(
      await code(safeFetch('http://boards.example.org/x', { allowedHosts: ['boards.example.org'] })),
    ).toBe('scheme_not_allowed');
    // Loopback http needs the explicit allowance.
    expect(await code(safeFetch(local('/json'), { allowedHosts: ['127.0.0.1'] }))).toBe('scheme_not_allowed');
    expect(await code(safeFetch(`http://localhost:${port}/json`, { allowedHosts: ['localhost'] }))).toBe(
      'scheme_not_allowed',
    );
    // The allowance covers loopback only, never http in general.
    expect(
      await code(
        safeFetch('http://boards.example.org/x', {
          allowedHosts: ['boards.example.org'],
          allowLoopbackHttp: true,
        }),
      ),
    ).toBe('scheme_not_allowed');
    for (const url of [
      'ftp://boards.example.org/x',
      'file:///etc/passwd',
      'data:text/plain,hi',
      'javascript:alert(1)',
    ]) {
      expect(await code(safeFetch(url, { allowedHosts: ['boards.example.org'] })), url).toBe(
        'scheme_not_allowed',
      );
    }
  });

  it('rejects credentials in the URL', async () => {
    expect(
      await code(
        safeFetch('https://user:pass@boards.example.org/x', { allowedHosts: ['boards.example.org'] }),
      ),
    ).toBe('credentials_in_url');
    expect(
      await code(safeFetch('https://token@boards.example.org/x', { allowedHosts: ['boards.example.org'] })),
    ).toBe('credentials_in_url');
    expect(await code(safeFetch(`http://u:p@127.0.0.1:${port}/json`, loopback()))).toBe('credentials_in_url');
  });

  it('rejects IP literals in every spelling, even when allowlisted', async () => {
    const literals = [
      'https://93.184.216.34/',
      'https://10.0.0.5/',
      'https://169.254.169.254/latest/meta-data/',
      'https://127.0.0.1/',
      'https://2130706433/', // decimal 127.0.0.1
      'https://0x7f000001/', // hexadecimal
      'https://0x7f.0.0.1/',
      'https://0177.0.0.1/', // octal
      'https://127.1/',
      'https://[::1]/',
      'https://[::ffff:10.0.0.1]/',
      'https://[2001:db8::1]/',
    ];
    for (const url of literals) {
      const host = new URL(url).host;
      expect(await code(safeFetch(url, { allowedHosts: [host] })), url).toBe('ip_literal_not_allowed');
    }
    // With the loopback allowance only loopback literals pass; other addresses stay refused.
    expect(await code(safeFetch('http://10.0.0.5/', loopback({ allowedHosts: ['10.0.0.5'] })))).toBe(
      'scheme_not_allowed',
    );
    expect(await code(safeFetch('https://10.0.0.5/', loopback({ allowedHosts: ['10.0.0.5'] })))).toBe(
      'ip_literal_not_allowed',
    );
  });

  it('rejects private host names unless the loopback allowance applies', async () => {
    for (const host of [
      'localhost',
      'storage',
      'db.internal',
      'printer.local',
      'api.localhost',
      'metadata',
    ]) {
      expect(await code(safeFetch(`https://${host}/`, { allowedHosts: [host] })), host).toBe(
        'private_host_not_allowed',
      );
    }
    expect(await code(safeFetch('https://db.internal/', loopback({ allowedHosts: ['db.internal'] })))).toBe(
      'private_host_not_allowed',
    );
    const response = await safeFetch(
      `http://localhost:${port}/json`,
      loopback({ allowedHosts: ['localhost'] }),
    );
    expect(response.status).toBe(200);
  });

  it('rejects malformed URLs', async () => {
    for (const url of [
      '',
      'not a url',
      '//boards.example.org/x',
      'https://boards.example.org\\@evil.io/',
      'https://boards.example.org/\n',
      ' https://boards.example.org/',
    ]) {
      expect(await code(safeFetch(url, { allowedHosts: ['boards.example.org'] })), JSON.stringify(url)).toBe(
        'invalid_url',
      );
    }
  });

  it('allowlists methods and headers', async () => {
    expect(await code(safeFetch(local('/json'), loopback({ method: 'TRACE' as 'GET' })))).toBe(
      'method_not_allowed',
    );
    expect(await code(safeFetch(local('/json'), loopback({ method: 'CONNECT' as 'GET' })))).toBe(
      'method_not_allowed',
    );
    for (const name of [
      'Cookie',
      'Host',
      'X-Forwarded-For',
      'Transfer-Encoding',
      'Content-Length',
      'Proxy-Authorization',
    ]) {
      expect(await code(safeFetch(local('/json'), loopback({ headers: { [name]: 'x' } }))), name).toBe(
        'header_not_allowed',
      );
    }
    expect(
      await code(safeFetch(local('/json'), loopback({ headers: { accept: 'a\r\nCookie: sid=1' } }))),
    ).toBe('header_not_allowed');
    expect(await code(safeFetch(local('/json'), loopback({ body: 'x' })))).toBe('invalid_options');
    expect(await code(safeFetch(local('/json'), loopback({ timeoutMs: 0 })))).toBe('invalid_options');
    expect(await code(safeFetch(local('/json'), loopback({ allowedHosts: ['*.example.org'] })))).toBe(
      'invalid_options',
    );
    expect(await code(safeFetch(local('/json'), loopback({ allowedHosts: ['https://example.org'] })))).toBe(
      'invalid_options',
    );
  });

  it('reports a refused connection as network_error and never puts the URL in the message', async () => {
    const closed = createServer();
    const closedPort = await listen(closed);
    await close(closed);
    const error = await rejection(
      safeFetch(`http://127.0.0.1:${closedPort}/x?token=s3cr3t-value`, loopback()),
    );
    expect(error.code).toBe('network_error');
    expect(error.message).not.toContain('s3cr3t-value');
    expect(error.message).not.toContain(String(closedPort));
  });
});

describe('assertSafeUrl', () => {
  it('applies the request rules to a configured endpoint', () => {
    expect(
      assertSafeUrl('https://boards.example.org/v1/jobs', { allowedHosts: ['boards.example.org'] }).hostname,
    ).toBe('boards.example.org');
    expect(
      assertSafeUrl('https://BOARDS.example.org:443/', { allowedHosts: ['boards.example.org'] }).port,
    ).toBe('');
    expect(() =>
      assertSafeUrl('https://boards.example.org/', { allowedHosts: ['other.example.org'] }),
    ).toThrow(SafeFetchError);
  });
});

describe('DNS guard', () => {
  it('classifies private, loopback, link-local and reserved addresses as not public', () => {
    for (const address of [
      '0.0.0.0',
      '10.1.2.3',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '198.18.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '::ffff:10.0.0.1',
      '::ffff:127.0.0.1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'ff02::1',
      '2001:db8::1',
      'not-an-address',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of [
      '93.184.216.34',
      '172.32.0.1',
      '8.8.8.8',
      '2606:4700:4700::1111',
      '::ffff:8.8.8.8',
    ]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });

  function resolveWith(
    addresses: { address: string; family: number }[],
  ): Promise<{ error: unknown; blocked: boolean; result: unknown }> {
    const state = { blocked: false };
    const fakeResolver = ((
      _host: string,
      _options: unknown,
      callback: (error: null, list: unknown) => void,
    ) => callback(null, addresses)) as unknown as Parameters<typeof guardedLookup>[2];
    return new Promise((resolve) => {
      guardedLookup({ allowLoopbackHttp: false }, state, fakeResolver)(
        'boards.example.org',
        { all: true },
        (error, result) => resolve({ error, blocked: state.blocked, result }),
      );
    });
  }

  it('refuses a name that resolves to a private address, even next to a public one', async () => {
    expect(await resolveWith([{ address: '10.0.0.5', family: 4 }])).toMatchObject({ blocked: true });
    expect(
      await resolveWith([
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ]),
    ).toMatchObject({ blocked: true });
    expect(await resolveWith([{ address: '::ffff:169.254.169.254', family: 6 }])).toMatchObject({
      blocked: true,
    });
    expect(await resolveWith([])).toMatchObject({ blocked: true });
  });

  it('passes public addresses through unchanged', async () => {
    const addresses = [{ address: '93.184.216.34', family: 4 }];
    expect(await resolveWith(addresses)).toEqual({ error: null, blocked: false, result: addresses });
  });
});

describe('safeFetch: trusted internal origins (the staging fixtures service)', () => {
  const fixtures = {
    allowedHosts: ['fixtures:8790'],
    allowLoopbackHttp: true,
    trustedInternalOrigins: ['http://fixtures:8790'],
  };

  function reason(run: () => unknown): string {
    try {
      run();
    } catch (error) {
      if (error instanceof SafeFetchError) return error.code;
      throw error;
    }
    return 'accepted';
  }

  it('accepts plain http to a single-label name only for an exact trusted origin', () => {
    expect(assertSafeUrl('http://fixtures:8790/feeds/greenhouse', fixtures).host).toBe('fixtures:8790');
    // The same address without the allowance is what staging met before: refused.
    expect(
      reason(() =>
        assertSafeUrl('http://fixtures:8790/feeds', {
          allowedHosts: ['fixtures:8790'],
          allowLoopbackHttp: true,
        }),
      ),
    ).toBe('scheme_not_allowed');
    // Another port, another name and another scheme are different origins.
    for (const url of ['http://fixtures:8791/', 'http://storage:8790/', 'https://fixtures:8790/']) {
      expect(
        reason(() =>
          assertSafeUrl(url, {
            ...fixtures,
            allowedHosts: ['fixtures:8790', 'fixtures:8791', 'storage:8790'],
          }),
        ),
        url,
      ).not.toBe('accepted');
    }
  });

  it('still needs the host in the allowlist', () => {
    expect(reason(() => assertSafeUrl('http://fixtures:8790/', { ...fixtures, allowedHosts: [] }))).toBe(
      'host_not_allowed',
    );
  });

  it('never covers a public name over http or an address literal', () => {
    expect(
      reason(() =>
        assertSafeUrl('http://fixtures.example.org/', {
          allowedHosts: ['fixtures.example.org'],
          trustedInternalOrigins: ['http://fixtures.example.org'],
        }),
      ),
    ).toBe('scheme_not_allowed');
    expect(
      reason(() =>
        assertSafeUrl('http://10.0.0.5:8790/', {
          allowedHosts: ['10.0.0.5:8790'],
          trustedInternalOrigins: ['http://10.0.0.5:8790'],
        }),
      ),
    ).toBe('scheme_not_allowed');
    expect(
      reason(() =>
        assertSafeUrl('https://10.0.0.5:8790/', {
          allowedHosts: ['10.0.0.5:8790'],
          trustedInternalOrigins: ['https://10.0.0.5:8790'],
        }),
      ),
    ).toBe('ip_literal_not_allowed');
  });

  it('accepts "host:port" entries and the trustedFixtureOrigins spelling', () => {
    expect(
      assertSafeUrl('http://fixtures:8790/x', {
        allowedHosts: ['fixtures:8790'],
        trustedFixtureOrigins: ['fixtures:8790'],
      }).pathname,
    ).toBe('/x');
    expect(
      assertSafeUrl('https://db.internal/x', {
        allowedHosts: ['db.internal'],
        trustedInternalOrigins: ['https://db.internal'],
      }).hostname,
    ).toBe('db.internal');
  });

  it('refuses malformed trusted entries', () => {
    for (const entry of [
      '',
      'http://fixtures:8790/path',
      'http://user@fixtures:8790',
      'ftp://fixtures',
      '*',
    ]) {
      expect(
        reason(() =>
          assertSafeUrl('https://boards.example.org/', {
            allowedHosts: ['boards.example.org'],
            trustedInternalOrigins: [entry],
          }),
        ),
        JSON.stringify(entry),
      ).toBe('invalid_options');
    }
  });

  function lookup(
    policy: Parameters<typeof guardedLookup>[0],
    addresses: { address: string; family: number }[],
  ): Promise<boolean> {
    const state = { blocked: false };
    const fakeResolver = ((
      _host: string,
      _options: unknown,
      callback: (error: null, list: unknown) => void,
    ) => callback(null, addresses)) as unknown as Parameters<typeof guardedLookup>[2];
    return new Promise((resolve) => {
      guardedLookup(policy, state, fakeResolver)('fixtures', { all: true }, () => resolve(!state.blocked));
    });
  }

  it('lets a trusted name resolve to a private network address, never to link-local or reserved space', async () => {
    const trusted = { allowLoopbackHttp: false, allowInternal: true };
    for (const address of ['172.18.0.5', '10.0.3.7', '192.168.1.20', '127.0.0.1']) {
      expect(await lookup(trusted, [{ address, family: 4 }]), address).toBe(true);
      expect(await lookup({ allowLoopbackHttp: false }, [{ address, family: 4 }]), address).toBe(false);
    }
    expect(await lookup(trusted, [{ address: 'fd00:1::5', family: 6 }])).toBe(true);
    for (const address of ['169.254.169.254', '0.0.0.0', '100.64.0.1', '224.0.0.1']) {
      expect(await lookup(trusted, [{ address, family: 4 }]), address).toBe(false);
    }
    expect(await lookup(trusted, [{ address: 'fe80::1', family: 6 }])).toBe(false);
  });

  it('reaches a trusted internal origin, and a redirect cannot carry the allowance to another origin', async () => {
    const options: SafeFetchOptions = {
      allowedHosts: [`localhost:${port}`, `localhost:${otherPort}`],
      trustedInternalOrigins: [`http://localhost:${port}`],
      timeoutMs: 5_000,
    };
    const response = await safeFetch(`http://localhost:${port}/json`, options);
    expect(response.status).toBe(200);
    const before = otherSeen.length;
    const target = encodeURIComponent(`http://localhost:${otherPort}/next`);
    expect(await code(safeFetch(`http://localhost:${port}/redirect?to=${target}`, options))).toBe(
      'scheme_not_allowed',
    );
    expect(otherSeen.length).toBe(before);
  });
});

describe('safeFetch: responses that never become a response', () => {
  let raw: TcpServer;
  let rawPort = 0;
  let reply = '';

  beforeAll(async () => {
    raw = createTcpServer((socket) => {
      socket.on('error', () => undefined);
      socket.once('data', () => {
        if (reply === '') socket.destroy();
        else socket.write(reply);
      });
    });
    rawPort = await new Promise<number>((resolve) => {
      raw.listen(0, '127.0.0.1', () => resolve((raw.address() as AddressInfo).port));
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => raw.close(() => resolve()));
  });

  it('ends a 101 Switching Protocols answer instead of waiting forever', async () => {
    reply = 'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n';
    const started = performance.now();
    const outcome = await Promise.race([
      rejection(safeFetch(`http://127.0.0.1:${rawPort}/`, loopback({ timeoutMs: 400 }))),
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 3_000)),
    ]);
    expect(outcome).not.toBe('hung');
    expect((outcome as SafeFetchError).code).toBe('network_error');
    expect(performance.now() - started).toBeLessThan(2_500);
  });

  it('ends when the caller aborts after a 101 answer', async () => {
    reply = 'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: h2c\r\n\r\n';
    const controller = new AbortController();
    const pending = rejection(
      safeFetch(`http://127.0.0.1:${rawPort}/`, loopback({ signal: controller.signal, timeoutMs: 5_000 })),
    );
    setTimeout(() => controller.abort(), 50);
    const outcome = await Promise.race([
      pending,
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 3_000)),
    ]);
    expect(outcome).not.toBe('hung');
  });

  it('reports a connection closed without an answer as network_error', async () => {
    reply = '';
    expect(await code(safeFetch(`http://127.0.0.1:${rawPort}/`, loopback({ timeoutMs: 2_000 })))).toBe(
      'network_error',
    );
  });
});

describe('safeFetch: what a failure says about the request', () => {
  it('marks a refused connection as not written and a timeout after connecting as written', async () => {
    const closed = createServer();
    const closedPort = await listen(closed);
    await close(closed);
    const refused = await rejection(safeFetch(`http://127.0.0.1:${closedPort}/x`, loopback()));
    expect(refused.code).toBe('network_error');
    expect(refused.requestWritten).toBe(false);
    const slow = await rejection(safeFetch(local('/slow'), loopback({ timeoutMs: 200 })));
    expect(slow.code).toBe('timeout');
    expect(slow.requestWritten).toBe(true);
    // Refused before anything was attempted: nothing was written either.
    const refusedUrl = await rejection(safeFetch('https://10.0.0.5/', { allowedHosts: ['10.0.0.5'] }));
    expect(refusedUrl.requestWritten).toBe(false);
  });
});

describe('safeFetch: a write never follows a redirect to another origin', () => {
  it('refuses a 307 or 308 that would re-send the body and Idempotency-Key elsewhere', async () => {
    const target = encodeURIComponent(`http://127.0.0.1:${otherPort}/next`);
    for (const status of [307, 308]) {
      const before = otherSeen.length;
      expect(
        await code(
          safeFetch(
            local(`/redirect?code=${status}&to=${target}`),
            loopback({
              method: 'POST',
              body: JSON.stringify({ answers: ['private'] }),
              headers: { 'content-type': 'application/json', 'idempotency-key': 'idem-key-0001' },
            }),
          ),
        ),
        String(status),
      ).toBe('invalid_redirect');
      expect(otherSeen.length).toBe(before);
    }
    // A DELETE without a body is still a write.
    expect(
      await code(safeFetch(local(`/redirect?code=307&to=${target}`), loopback({ method: 'DELETE' }))),
    ).toBe('invalid_redirect');
  });

  it('still follows a same-origin 307 with the body, and a cross-origin 303 as a GET', async () => {
    const options = loopback({ method: 'POST', body: 'payload', headers: { 'content-type': 'text/plain' } });
    const same = await safeFetch(local('/redirect?code=307&to=/echo'), options);
    expect(same.json()).toMatchObject({ method: 'POST', body: 'payload' });
    const target = encodeURIComponent(`http://127.0.0.1:${otherPort}/next`);
    const see = await safeFetch(local(`/redirect?code=303&to=${target}`), options);
    expect(see.json()).toEqual({ other: true });
    expect(otherSeen.at(-1)).toMatchObject({ method: 'GET', body: '' });
  });
});

describe('safeFetch: restricted portals', () => {
  const portals = [
    'https://www.linkedin.com/jobs',
    'https://linkedin.com/',
    'https://in.indeed.com/viewjob',
    'https://indeed.com./',
    'https://www.naukri.com/',
    'https://NAUKRIGULF.com/',
    'https://api.jobs.naukrigulf.com/x',
  ];

  it('refuses them even when a caller allowlists the host', async () => {
    for (const url of portals) {
      const host = new URL(url).host.replace(/\.$/, '');
      const error = await rejection(safeFetch(url, { allowedHosts: [host] }));
      expect(error.code, url).toBe('host_not_allowed');
      expect(error.reason, url).toBe('restricted_host');
      expect(() => assertSafeUrl(url, { allowedHosts: [host] }), url).toThrow(SafeFetchError);
    }
  });

  it('refuses a redirect to one of them', async () => {
    const target = encodeURIComponent('https://www.linkedin.com/jobs');
    const error = await rejection(
      safeFetch(
        local(`/redirect?to=${target}`),
        loopback({ allowedHosts: ['127.0.0.1', 'www.linkedin.com'] }),
      ),
    );
    expect(error.reason).toBe('restricted_host');
  });

  it('does not catch look-alike names', () => {
    for (const host of ['notlinkedin.com', 'linkedin.com.example.org', 'indeed.co.uk.example.org']) {
      expect(assertSafeUrl(`https://${host}/`, { allowedHosts: [host] }).hostname).toBe(host);
    }
  });
});

describe('DNS guard: IPv6 transition and legacy ranges', () => {
  it('treats them as not public', () => {
    for (const address of [
      '2002:7f00:1::1', // 6to4 of 127.0.0.1
      '2002:a00:1::1', // 6to4 of 10.0.0.1
      '::127.0.0.1', // IPv4-compatible
      '64:ff9b:1::a9fe:a9fe', // local-use NAT64 of 169.254.169.254
      '64:ff9b::7f00:1',
      'fec0::1', // site-local
      '2001::1', // Teredo
      '2001:20::1',
      '100::1', // discard-only
      '3fff::1', // documentation
      '4000::1', // outside the global unicast block
      '192.88.99.1', // 6to4 relay anycast
      '::ffff:192.88.99.1',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ['2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '2001:4860:4860::8888']) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });
});

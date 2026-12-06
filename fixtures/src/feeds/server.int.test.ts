import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createFeedHandler, startFeedServer } from './index';
import type { FeedServer } from './index';

const GREENHOUSE = '/greenhouse/v1/boards/acmenetworks/jobs';
const LEVER = '/lever/v0/postings/globexsystems';
const ASHBY = '/ashby/posting-api/job-board/initech';

const NETWORK_ENGINEER = '4012345101';
const LEVER_IT_SUPPORT = '7a1c2e54-3b6d-4f80-9a21-5c0e8d7f1a01';
const ASHBY_AV_SUPPORT = 'b3d9f6a2-18c4-4e7b-8f35-2a6c9e0d4b01';

interface GreenhouseList {
  jobs: Record<string, unknown>[];
  meta: { total: number };
}
interface AshbyList {
  apiVersion: string;
  jobs: Record<string, unknown>[];
}
type LeverList = Record<string, unknown>[];

let server: FeedServer;

beforeAll(async () => {
  server = await startFeedServer();
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.control.restore();
});

function get(path: string, init?: RequestInit): Promise<Response> {
  return fetch(server.url + path, init);
}

async function getJson<T>(path: string): Promise<T> {
  const response = await get(path);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
  return (await response.json()) as T;
}

describe('startFeedServer', () => {
  it('listens on an ephemeral loopback port', () => {
    expect(server.port).toBeGreaterThan(0);
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
  });

  it('closes even while a delayed request is pending', async () => {
    const other = await startFeedServer({ port: 0, host: '127.0.0.1' });
    other.control.setDelay(30_000);
    const pending = fetch(other.url + LEVER).then(
      () => 'answered',
      () => 'aborted',
    );
    // The request must have reached the handler before the server is closed.
    await expect.poll(() => other.control.requestLog().length).toBe(1);
    await other.close();
    await expect(pending).resolves.toBe('aborted');
  });
});

describe('Greenhouse route', () => {
  it('serves the whole board, with content only when content=true is sent', async () => {
    const withContent = await getJson<GreenhouseList>(`${GREENHOUSE}?content=true`);
    expect(withContent.meta).toEqual({ total: 5 });
    expect(withContent.jobs).toHaveLength(5);
    expect(withContent.jobs[0]).toMatchObject({
      id: 4012345101,
      title: 'Network Engineer',
      requisition_id: 'REQ-1042',
      company_name: 'Acme Networks',
      location: { name: 'Dubai, UAE' },
    });
    expect(typeof withContent.jobs[0]?.['content']).toBe('string');
    expect(withContent.jobs[0]).toHaveProperty('departments');
    expect(withContent.jobs[0]).toHaveProperty('offices');

    const bare = await getJson<GreenhouseList>(GREENHOUSE);
    expect(bare.meta).toEqual({ total: 5 });
    for (const job of bare.jobs) {
      expect(job).not.toHaveProperty('content');
      expect(job).not.toHaveProperty('departments');
      expect(job).not.toHaveProperty('offices');
      expect(job).toHaveProperty('absolute_url');
    }
  });

  it('serves a single job post and answers 404 for an unknown one', async () => {
    const job = await getJson<Record<string, unknown>>(`${GREENHOUSE}/${NETWORK_ENGINEER}`);
    expect(job).toMatchObject({ id: 4012345101, requisition_id: 'REQ-1042' });
    expect(typeof job['content']).toBe('string');

    const missing = await get(`${GREENHOUSE}/1`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ status: 404, error: 'Job not found' });
  });

  it('answers the documented 404 body for an unknown board', async () => {
    const response = await get('/greenhouse/v1/boards/no-such-board/jobs?content=true');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('etag')).toBeNull();
    expect(await response.json()).toEqual({ status: 404, error: 'Job not found' });
  });
});

describe('Lever route', () => {
  it('serves a bare array', async () => {
    const postings = await getJson<LeverList>(`${LEVER}?mode=json`);
    expect(postings.map((posting) => posting['text'])).toEqual([
      'IT Support Engineer',
      'Desktop Support Specialist',
      'Network Administrator',
      'Marketing Manager',
    ]);
  });

  it('pages with skip and limit until a short page', async () => {
    const pages: string[][] = [];
    for (let skip = 0; ; skip += 3) {
      const page = await getJson<LeverList>(`${LEVER}?mode=json&skip=${skip}&limit=3`);
      pages.push(page.map((posting) => String(posting['text'])));
      if (page.length < 3) break;
    }
    expect(pages).toEqual([
      ['IT Support Engineer', 'Desktop Support Specialist', 'Network Administrator'],
      ['Marketing Manager'],
    ]);

    expect(await getJson<LeverList>(`${LEVER}?mode=json&skip=4&limit=100`)).toEqual([]);
    expect(await getJson<LeverList>(`${LEVER}?mode=json&skip=1`)).toHaveLength(3);
    expect(await getJson<LeverList>(`${LEVER}?mode=json&limit=100`)).toHaveLength(4);
    // Malformed paging values count as absent: nothing is skipped or cut.
    expect(await getJson<LeverList>(`${LEVER}?mode=json&skip=-1&limit=abc`)).toHaveLength(4);
  });

  it('refuses the HTML modes', async () => {
    const response = await get(`${LEVER}?mode=html`);
    expect(response.status).toBe(400);
  });

  it('answers the documented 404 body for an unknown site', async () => {
    const response = await get('/lever/v0/postings/no-such-site?mode=json');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ ok: false, error: 'Document not found' });
  });

  it('always answers 503 for umbrella-offline', async () => {
    const path = '/lever/v0/postings/umbrella-offline?mode=json&skip=0&limit=100';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await get(path);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ok: false, error: 'Service Unavailable' });
    }
    // restore() keeps the built-in outage; only healBoard lifts it.
    server.control.restore();
    expect((await get(path)).status).toBe(503);
    server.control.healBoard('lever', 'umbrella-offline');
    expect(await getJson<LeverList>(path)).toEqual([]);
  });
});

describe('Ashby route', () => {
  it('serves the job board, with compensation only when includeCompensation=true is sent', async () => {
    const full = await getJson<AshbyList>(`${ASHBY}?includeCompensation=true`);
    expect(full.apiVersion).toBe('1');
    expect(full.jobs.map((job) => job['title'])).toEqual([
      'AV Support Engineer',
      'Network Operations Engineer',
      'IT Helpdesk Technician',
      'Chef',
    ]);
    expect(full.jobs[0]).toHaveProperty('compensation.summaryComponents.0.currencyCode', 'AED');

    const bare = await getJson<AshbyList>(ASHBY);
    for (const job of bare.jobs) expect(job).not.toHaveProperty('compensation');
  });

  it('serves the second Ashby board', async () => {
    const board = await getJson<AshbyList>('/ashby/posting-api/job-board/globex?includeCompensation=true');
    expect(board.jobs.map((job) => job['title'])).toEqual(['IT Support Engineer', 'Network Administrator']);
  });

  it('answers a plain-text 404 for an unknown board', async () => {
    const response = await get('/ashby/posting-api/job-board/no-such-board?includeCompensation=true');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe('Not Found');
  });
});

describe('routing', () => {
  it('answers 404 for paths that are not a provider route', async () => {
    for (const path of [
      '/',
      '/greenhouse',
      '/lever/v0/postings',
      '/ashby/posting-api/job-board/initech/extra',
    ]) {
      const response = await get(path);
      expect(response.status, path).toBe(404);
      expect(await response.json()).toEqual({ error: 'not_found' });
    }
  });

  it('does not treat object keys or encoded separators as boards', async () => {
    expect((await get('/lever/v0/postings/__proto__?mode=json')).status).toBe(404);
    expect((await get('/lever/v0/postings/constructor?mode=json')).status).toBe(404);
    expect((await get('/lever/v0/postings/%E0%A4%A?mode=json')).status).toBe(404);
    expect((await get('/greenhouse/v1/boards/acmenetworks%2Fjobs/jobs')).status).toBe(404);
  });

  it('refuses methods other than GET and HEAD', async () => {
    const response = await get(LEVER, { method: 'POST', body: '{}' });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, HEAD');
    // Nothing was added: the fixture is read-only over HTTP.
    expect(server.control.postings('lever', 'globexsystems')).toHaveLength(4);
  });

  it('answers HEAD without a body', async () => {
    const response = await get(`${GREENHOUSE}?content=true`, { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toMatch(/^W\/"/);
    expect(await response.text()).toBe('');
  });
});

describe('ETag and If-None-Match', () => {
  it.each([
    `${GREENHOUSE}?content=true`,
    `${LEVER}?mode=json&skip=0&limit=100`,
    `${ASHBY}?includeCompensation=true`,
  ])('revalidates %s', async (path) => {
    const first = await get(path);
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^W\/"[\w-]+"$/);
    await first.arrayBuffer();
    if (etag === null) throw new Error('missing etag');

    const second = await get(path, { headers: { 'if-none-match': etag } });
    expect(second.status).toBe(304);
    expect(second.headers.get('etag')).toBe(etag);
    expect(await second.text()).toBe('');

    // Strong form of the same tag and a list of candidates also match (weak comparison).
    const strong = etag.replace(/^W\//, '');
    expect((await get(path, { headers: { 'if-none-match': `"other", ${strong}` } })).status).toBe(304);
    expect((await get(path, { headers: { 'if-none-match': '"other"' } })).status).toBe(200);
  });

  it('changes the ETag when the board changes, and returns to the old one after restore()', async () => {
    const path = `${GREENHOUSE}?content=true`;
    const before = (await get(path)).headers.get('etag');
    if (before === null) throw new Error('missing etag');

    expect(server.control.removePosting('greenhouse', 'acmenetworks', NETWORK_ENGINEER)).toBe(true);
    const changed = await get(path, { headers: { 'if-none-match': before } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(before);
    expect(((await changed.json()) as GreenhouseList).meta.total).toBe(4);

    server.control.restore();
    expect((await get(path, { headers: { 'if-none-match': before } })).status).toBe(304);
  });

  it('gives different representations of one board different ETags', async () => {
    const withContent = (await get(`${GREENHOUSE}?content=true`)).headers.get('etag');
    const bare = (await get(GREENHOUSE)).headers.get('etag');
    expect(withContent).not.toBe(bare);
  });

  it('never answers 304 for a failing board', async () => {
    const path = `${ASHBY}?includeCompensation=true`;
    const etag = (await get(path)).headers.get('etag');
    if (etag === null) throw new Error('missing etag');
    server.control.failBoard('ashby', 'initech', 500);
    expect((await get(path, { headers: { 'if-none-match': etag } })).status).toBe(500);
  });
});

describe('control', () => {
  it('failBoard answers the status in the provider style until healBoard', async () => {
    server.control.failBoard('greenhouse', 'acmenetworks', 500);
    server.control.failBoard('lever', 'globexsystems', 429, { retryAfterSeconds: 7 });
    server.control.failBoard('ashby', 'initech', 502);

    const greenhouse = await get(`${GREENHOUSE}?content=true`);
    expect(greenhouse.status).toBe(500);
    expect(await greenhouse.json()).toEqual({ status: 500, error: 'Internal Server Error' });

    const lever = await get(`${LEVER}?mode=json`);
    expect(lever.status).toBe(429);
    expect(lever.headers.get('retry-after')).toBe('7');
    expect(await lever.json()).toEqual({ ok: false, error: 'Too Many Requests' });

    const ashby = await get(ASHBY);
    expect(ashby.status).toBe(502);
    expect(ashby.headers.get('content-type')).toContain('text/plain');
    expect(await ashby.text()).toBe('Bad Gateway');

    // Other boards of the same provider are unaffected.
    expect((await get('/ashby/posting-api/job-board/globex')).status).toBe(200);

    server.control.healBoard('greenhouse', 'acmenetworks');
    expect((await get(GREENHOUSE)).status).toBe(200);
    expect((await get(ASHBY)).status).toBe(502);
  });

  it('failBoard rejects a status that is not an HTTP error', () => {
    expect(() => server.control.failBoard('lever', 'globexsystems', 200)).toThrow(RangeError);
    expect(() => server.control.failBoard('lever', 'globexsystems', 700)).toThrow(RangeError);
  });

  it('removePosting takes a posting out of the listing', async () => {
    expect(server.control.removePosting('lever', 'globexsystems', LEVER_IT_SUPPORT)).toBe(true);
    const postings = await getJson<LeverList>(`${LEVER}?mode=json`);
    expect(postings).toHaveLength(3);
    expect(postings.map((posting) => posting['id'])).not.toContain(LEVER_IT_SUPPORT);

    expect(server.control.removePosting('lever', 'globexsystems', LEVER_IT_SUPPORT)).toBe(false);
    expect(server.control.removePosting('lever', 'no-such-site', LEVER_IT_SUPPORT)).toBe(false);
  });

  it('addPosting appends to a board and can create a new board', async () => {
    server.control.addPosting('ashby', 'initech', {
      id: 'added-1',
      title: 'Wi-Fi Engineer',
      location: 'Dubai',
    });
    const board = await getJson<AshbyList>(ASHBY);
    expect(board.jobs).toHaveLength(5);
    expect(board.jobs.at(-1)).toEqual({ id: 'added-1', title: 'Wi-Fi Engineer', location: 'Dubai' });

    server.control.addPosting('greenhouse', 'newboard', { id: 7, title: 'Network Technician' });
    const created = await getJson<GreenhouseList>('/greenhouse/v1/boards/newboard/jobs');
    expect(created).toEqual({ jobs: [{ id: 7, title: 'Network Technician' }], meta: { total: 1 } });
  });

  it('updatePosting edits a posting in place', async () => {
    expect(
      server.control.updatePosting('ashby', 'initech', ASHBY_AV_SUPPORT, { title: 'Senior AV Engineer' }),
    ).toBe(true);
    const board = await getJson<AshbyList>(ASHBY);
    expect(board.jobs[0]).toMatchObject({
      id: ASHBY_AV_SUPPORT,
      title: 'Senior AV Engineer',
      location: 'Dubai',
    });
    expect(server.control.updatePosting('ashby', 'initech', 'missing', { title: 'x' })).toBe(false);
  });

  it('postings() returns a copy that cannot change the served data', async () => {
    const copy = server.control.postings('ashby', 'initech');
    expect(copy).toHaveLength(4);
    copy?.splice(0);
    expect((await getJson<AshbyList>(ASHBY)).jobs).toHaveLength(4);
    expect(server.control.postings('ashby', 'no-such-board')).toBeNull();
  });

  it('restore() brings back postings, failures, delay and an empty request log', async () => {
    server.control.removePosting('greenhouse', 'acmenetworks', NETWORK_ENGINEER);
    server.control.addPosting('greenhouse', 'newboard', { id: 7, title: 'Network Technician' });
    server.control.failBoard('ashby', 'initech', 500);
    server.control.setDelay(5);
    await get(GREENHOUSE);

    server.control.restore();

    expect(server.control.requestLog()).toEqual([]);
    expect((await getJson<GreenhouseList>(GREENHOUSE)).meta.total).toBe(5);
    expect((await get('/greenhouse/v1/boards/newboard/jobs')).status).toBe(404);
    expect((await get(ASHBY)).status).toBe(200);
  });

  it('setDelay holds every answer back', async () => {
    server.control.setDelay(120);
    const started = performance.now();
    const response = await get(`${LEVER}?mode=json`);
    const elapsed = performance.now() - started;
    expect(response.status).toBe(200);
    // Timers may fire a millisecond or two early; the point is that the answer did not come at once.
    expect(elapsed).toBeGreaterThanOrEqual(100);

    server.control.setDelay(0);
    expect((await get(`${LEVER}?mode=json`)).status).toBe(200);
    expect(() => server.control.setDelay(-1)).toThrow(RangeError);
    expect(() => server.control.setDelay(Number.NaN)).toThrow(RangeError);
  });

  it('requestLog() records method and path only', async () => {
    await get(`${GREENHOUSE}?content=true`, { headers: { authorization: 'Bearer not-logged' } });
    await get(`${LEVER}?mode=json&skip=0&limit=100`, { method: 'HEAD' });
    await get('/ashby/posting-api/job-board/no-such-board');

    const log = server.control.requestLog();
    expect(log).toEqual([
      { method: 'GET', path: GREENHOUSE },
      { method: 'HEAD', path: LEVER },
      { method: 'GET', path: '/ashby/posting-api/job-board/no-such-board' },
    ]);
    expect(JSON.stringify(log)).not.toMatch(/content=true|not-logged|skip/);

    // The returned array is a copy.
    log.length = 0;
    expect(server.control.requestLog()).toHaveLength(3);
    server.control.clearRequestLog();
    expect(server.control.requestLog()).toEqual([]);
  });
});

describe('createFeedHandler', () => {
  it('mounts the feeds under a prefix and leaves other paths to the host server', async () => {
    const handler = createFeedHandler({ prefix: '/feeds/' });
    const host = createServer((req, res) => {
      if (!handler(req, res)) res.writeHead(418).end('host');
    });
    await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(host.address() as AddressInfo).port}`;

    try {
      const listing = await fetch(`${origin}/feeds${GREENHOUSE}?content=true`);
      expect(listing.status).toBe(200);
      expect(((await listing.json()) as GreenhouseList).meta.total).toBe(5);

      const unknownBoard = await fetch(`${origin}/feeds/lever/v0/postings/no-such-site`);
      expect(unknownBoard.status).toBe(404);
      expect(await unknownBoard.json()).toEqual({ ok: false, error: 'Document not found' });

      // Inside the prefix but not a provider route: the handler answers 404 itself.
      expect((await fetch(`${origin}/feeds`)).status).toBe(404);
      expect((await fetch(`${origin}/feeds/unknown`)).status).toBe(404);

      // Outside the prefix (including look-alike prefixes): the host answers.
      for (const path of [GREENHOUSE, '/feedsx/lever/v0/postings/globexsystems', '/sample-employer/api/v1']) {
        const response = await fetch(origin + path);
        expect(response.status, path).toBe(418);
        expect(await response.text()).toBe('host');
      }

      expect(handler.control.requestLog()).toEqual([
        { method: 'GET', path: `/feeds${GREENHOUSE}` },
        { method: 'GET', path: '/feeds/lever/v0/postings/no-such-site' },
        { method: 'GET', path: '/feeds' },
        { method: 'GET', path: '/feeds/unknown' },
      ]);
    } finally {
      await new Promise<void>((resolve) => {
        host.close(() => resolve());
        host.closeAllConnections();
      });
    }
  });

  it('keeps separate state per handler', () => {
    const one = createFeedHandler();
    const two = createFeedHandler();
    one.control.removePosting('ashby', 'initech', ASHBY_AV_SUPPORT);
    expect(one.control.postings('ashby', 'initech')).toHaveLength(3);
    expect(two.control.postings('ashby', 'initech')).toHaveLength(4);
  });
});

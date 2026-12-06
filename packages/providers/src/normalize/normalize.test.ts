import { APP_ENVS, PostingSchema } from '@jaa/contracts';
import type { Posting } from '@jaa/contracts';
import { AppError, assertSafeUrl, isSafeFetchError } from '@jaa/platform';
import { describe, expect, it } from 'vitest';
import * as z from 'zod';

import type { ProviderEnvironment } from '../types';
import { isValidBoardToken, parseFixtureAddress, resolveFeedEndpoint } from './board';
import type { FeedEndpoint } from './board';
import { collectPostings, listingResult, rawItemId } from './feed';
import { buildPosting, joinLocations, normalizeCompensation } from './posting';
import type { PostingDraft } from './posting';
import { postingRevision } from './revision';
import { classifyRoute } from './route';
import { parseTimestamp } from './time';

const environment = (overrides: Partial<ProviderEnvironment> = {}): ProviderEnvironment => ({
  env: 'test',
  feedsBaseUrl: null,
  sampleEmployerBaseUrl: null,
  sampleEmployerApiKey: null,
  ...overrides,
});

const REAL = { origin: 'https://api.lever.co', hosts: ['api.lever.co', 'api.eu.lever.co'] };

describe('isValidBoardToken', () => {
  it.each([
    'acmenetworks',
    'acme-networks',
    'Acme_Networks.2',
    'a',
    'A1',
    'umbrella-offline',
    'a'.repeat(100),
  ])('accepts %j', (token) => {
    expect(isValidBoardToken(token)).toBe(true);
  });

  it.each([
    '',
    ' ',
    '.',
    '..',
    'a..b',
    '../etc/passwd',
    'acme/jobs',
    'acme?x=1',
    'acme#frag',
    'acme networks',
    '-acme',
    'acme-',
    '.acme',
    'acme%2f..',
    'acme\\jobs',
    'acme@evil.example',
    'acme:8080',
    'acmé',
    'a'.repeat(101),
    'acme\n',
  ])('rejects %j', (token) => {
    expect(isValidBoardToken(token)).toBe(false);
  });
});

describe('resolveFeedEndpoint', () => {
  it('uses the fixed provider origin and host list when no fixture feed is configured', () => {
    expect(resolveFeedEndpoint(environment({ env: 'production' }), 'lever', REAL)).toEqual({
      baseUrl: 'https://api.lever.co',
      hosts: ['api.lever.co', 'api.eu.lever.co'],
      allowLoopbackHttp: false,
      fixture: false,
      trustedInternalOrigins: [],
    });
  });

  it('never trusts an internal origin for a real provider, in any environment', () => {
    for (const env of APP_ENVS) {
      const endpoint = resolveFeedEndpoint(environment({ env }), 'greenhouse', REAL);
      expect(endpoint.trustedInternalOrigins).toEqual([]);
      expect(endpoint.allowLoopbackHttp).toBe(false);
    }
  });

  it('makes the staging fixture service reachable: http://fixtures:8790 passes the hardened fetch', () => {
    const endpoint = resolveFeedEndpoint(
      environment({ env: 'staging', feedsBaseUrl: 'http://fixtures:8790/feeds' }),
      'greenhouse',
      REAL,
    );
    expect(endpoint).toEqual({
      baseUrl: 'http://fixtures:8790/feeds/greenhouse',
      hosts: ['fixtures:8790'],
      allowLoopbackHttp: true,
      fixture: true,
      trustedInternalOrigins: ['http://fixtures:8790'],
    });
    const url = `${endpoint.baseUrl}/v1/boards/acmenetworks/jobs?content=true`;
    const access = (from: FeedEndpoint) => ({
      allowedHosts: from.hosts,
      allowLoopbackHttp: from.allowLoopbackHttp,
      trustedInternalOrigins: from.trustedInternalOrigins,
    });
    // The rules of the hardened fetch itself, with exactly what the endpoint hands to the client.
    expect(assertSafeUrl(url, access(endpoint)).host).toBe('fixtures:8790');
    // Without the trusted origin (what this package used to pass) every request was refused.
    const refusal = (() => {
      try {
        assertSafeUrl(url, access({ ...endpoint, trustedInternalOrigins: [] }));
        return 'accepted';
      } catch (error) {
        return isSafeFetchError(error) ? error.code : 'other';
      }
    })();
    expect(refusal).toBe('scheme_not_allowed');
    // The allowance is the fixture's own origin and nothing else.
    expect(() => assertSafeUrl('http://fixtures:8791/feeds/greenhouse', access(endpoint))).toThrow();
    expect(() => assertSafeUrl('http://db:8790/feeds/greenhouse', access(endpoint))).toThrow();
  });

  it('points at <feedsBaseUrl>/<provider> and allows only that host', () => {
    expect(
      resolveFeedEndpoint(environment({ feedsBaseUrl: 'http://127.0.0.1:8790/feeds/' }), 'greenhouse', REAL),
    ).toEqual({
      baseUrl: 'http://127.0.0.1:8790/feeds/greenhouse',
      hosts: ['127.0.0.1:8790'],
      allowLoopbackHttp: true,
      fixture: true,
      // Harmless for an address literal: the hardened fetch honours it for a private name only.
      trustedInternalOrigins: ['http://127.0.0.1:8790'],
    });
    expect(
      resolveFeedEndpoint(
        environment({ env: 'staging', feedsBaseUrl: 'https://fixtures.example.org' }),
        'ashby',
        REAL,
      ),
    ).toEqual({
      baseUrl: 'https://fixtures.example.org/ashby',
      hosts: ['fixtures.example.org'],
      allowLoopbackHttp: false,
      fixture: true,
      trustedInternalOrigins: ['https://fixtures.example.org'],
    });
  });

  it('refuses fixture feeds in production', () => {
    const attempt = () =>
      resolveFeedEndpoint(
        environment({ env: 'production', feedsBaseUrl: 'http://127.0.0.1:8790/feeds' }),
        'lever',
        REAL,
      );
    expect(attempt).toThrow(AppError);
    expect(attempt).toThrow(/production/);
    // Also for the staging address: no configuration reaches a trusted internal origin in production.
    expect(() =>
      resolveFeedEndpoint(
        environment({ env: 'production', feedsBaseUrl: 'http://fixtures:8790/feeds' }),
        'lever',
        REAL,
      ),
    ).toThrow(expect.objectContaining({ code: 'feature_disabled' }));
  });

  it.each([
    'https://www.linkedin.com/x',
    'https://linkedin.com',
    'https://in.indeed.com/feeds',
    'https://www.naukri.com/feeds',
    'https://www.naukrigulf.com./feeds',
    'https://boards-api.greenhouse.io',
    'https://api.eu.lever.co/feeds',
    'https://API.ashbyhq.com/feeds',
  ])('refuses %j as a fixture address: a job portal or a real provider', (feedsBaseUrl) => {
    for (const env of ['development', 'test', 'staging'] as const) {
      expect(() => resolveFeedEndpoint(environment({ env, feedsBaseUrl }), 'lever', REAL)).toThrow(
        expect.objectContaining({ name: 'AppError', code: 'internal_error' }),
      );
    }
    expect(() => parseFixtureAddress(feedsBaseUrl, 'The address')).toThrow(AppError);
  });

  it('accepts a fixture address whose name merely resembles a portal or a provider', () => {
    for (const address of ['https://notlinkedin.example.org/feeds', 'https://greenhouse.io.example.org']) {
      expect(parseFixtureAddress(address, 'The address').href).toContain('example.org');
    }
  });

  it.each([
    'not a url',
    'ftp://127.0.0.1/feeds',
    'http://user:pw@127.0.0.1/feeds',
    'http://127.0.0.1/feeds?x=1',
  ])('refuses the malformed fixture address %j', (feedsBaseUrl) => {
    expect(() => resolveFeedEndpoint(environment({ feedsBaseUrl }), 'lever', REAL)).toThrow(AppError);
  });
});

describe('classifyRoute', () => {
  it.each([
    ['greenhouse', 'https://job-boards.greenhouse.io/acme/jobs/1?gh_jid=1', 'native'],
    ['greenhouse', 'https://boards.greenhouse.io/acme/jobs/1', 'native'],
    ['greenhouse', 'https://job-boards.eu.greenhouse.io/acme/jobs/1', 'native'],
    ['greenhouse', 'https://careers.acmenetworks.example/open-roles?gh_jid=1', 'external'],
    ['greenhouse', 'https://jobs.lever.co/acme/1/apply', 'external'],
    ['greenhouse', 'https://job-boards.greenhouse.io.evil.example/acme/jobs/1', 'external'],
    ['greenhouse', 'https://evil.example/job-boards.greenhouse.io', 'external'],
    ['greenhouse', 'http://job-boards.greenhouse.io/acme/jobs/1', 'external'],
    ['lever', 'https://jobs.lever.co/acme/1/apply', 'native'],
    ['lever', 'https://jobs.eu.lever.co/acme/1/apply', 'native'],
    ['lever', 'https://JOBS.LEVER.CO/acme/1/apply', 'native'],
    ['lever', 'https://api.lever.co/v0/postings/acme/1', 'external'],
    ['ashby', 'https://jobs.ashbyhq.com/acme/1/application', 'native'],
    ['ashby', 'https://jobs.lever.co/acme/1/apply?utm_source=ashby', 'external'],
  ] as const)('%s %s -> %s', (provider, url, type) => {
    const route = classifyRoute(provider, url);
    expect(route.type).toBe(type);
    expect(route.evidence.source).toBe('source_metadata');
    expect(route.evidence.detail).toContain(new URL(url).hostname);
    expect(route.evidence.detail).not.toContain('?');
  });

  it('is unknown without evidence when there is no usable apply link', () => {
    for (const url of [null, 'not a url']) {
      expect(classifyRoute('lever', url)).toEqual({
        type: 'unknown',
        evidence: { source: 'none', detail: 'The source gave no usable apply link.' },
      });
    }
  });

  it('never claims integration-verified evidence', () => {
    const sources = ['https://jobs.lever.co/a/1/apply', 'https://x.example/a', null].map(
      (url) => classifyRoute('lever', url).evidence.source,
    );
    expect(sources).not.toContain('integration_verified');
    expect(sources).not.toContain('user_label');
  });
});

describe('normalizeCompensation', () => {
  it.each([
    [null, null],
    [{ min: null, max: null, currency: 'AED', period: 'month' }, null],
    [{ min: 12000, max: 9000, currency: 'AED', period: 'month' }, null],
    [{ min: -1, max: undefined, currency: 'AED', period: null }, null],
    [{ min: Number.NaN, max: Number.POSITIVE_INFINITY, currency: 'AED', period: null }, null],
    [
      { min: 9000, max: 12000, currency: 'aed', period: 'month' },
      { min: 9000, max: 12000, currency: 'AED', period: 'month' },
    ],
    [
      { min: 1800000, max: undefined, currency: 'rupees', period: 'year' },
      { min: 1800000, max: null, currency: null, period: 'year' },
    ],
    [
      { min: undefined, max: 25.5, currency: null, period: null },
      { min: null, max: 25.5, currency: null, period: null },
    ],
  ] as const)('%j -> %j', (draft, expected) => {
    expect(normalizeCompensation(draft)).toEqual(expected);
  });
});

describe('joinLocations', () => {
  it('keeps unique labels in order and joins them the way parseLocations splits', () => {
    expect(joinLocations(['Pune', ' pune ', null, '', 'Mumbai', undefined])).toBe('Pune; Mumbai');
    expect(joinLocations([null, '  '])).toBeNull();
    expect(joinLocations(['x'.repeat(400)])?.length).toBeLessThanOrEqual(300);
  });
});

describe('parseTimestamp', () => {
  it('normalises offsets and epoch milliseconds to UTC', () => {
    expect(parseTimestamp('2026-11-12T03:30:44-05:00')?.toISOString()).toBe('2026-11-12T08:30:44.000Z');
    expect(parseTimestamp(1794808800000)?.toISOString()).toBe('2026-11-16T06:00:00.000Z');
    expect(parseTimestamp('yesterday')).toBeNull();
    expect(parseTimestamp(null)).toBeNull();
    expect(parseTimestamp(undefined)).toBeNull();
  });

  it.each([
    ['2026-11-12T03:30:44-0500', '2026-11-12T08:30:44.000Z'],
    ['2026-11-12T03:30:44-05', '2026-11-12T08:30:44.000Z'],
    ['2026-11-12T03:30:44+05:30', '2026-11-11T22:00:44.000Z'],
    ['2026-11-12T03:30:44Z', '2026-11-12T03:30:44.000Z'],
    ['2026-11-12t03:30:44z', '2026-11-12T03:30:44.000Z'],
    ['2026-11-12T03:30:44.123456Z', '2026-11-12T03:30:44.123Z'],
    ['2026-11-12 03:30:44 +0000', '2026-11-12T03:30:44.000Z'],
    ['2026-11-12T03:30', '2026-11-12T03:30:00.000Z'],
    // No offset and a date alone are read as UTC, so the result does not depend on the machine.
    ['2026-11-12T03:30:44', '2026-11-12T03:30:44.000Z'],
    ['2026-11-12', '2026-11-12T00:00:00.000Z'],
    ['  2026-11-12T03:30:44Z ', '2026-11-12T03:30:44.000Z'],
  ])('reads %j whatever way the offset is spelled', (value, expected) => {
    expect(parseTimestamp(value)?.toISOString()).toBe(expected);
  });

  it.each([
    'last week',
    '19 November',
    '1794808800000',
    '2026-13-45T00:00:00Z',
    '2026-11-12T25:00:00Z',
    '',
    Number.NaN,
    Number.POSITIVE_INFINITY,
    -1,
    8.64e15,
    true,
    {},
    ['2026-11-12'],
  ])('answers null for %j instead of throwing or guessing', (value) => {
    expect(parseTimestamp(value)).toBeNull();
  });
});

describe('collectPostings and listingResult', () => {
  const ItemSchema = z.object({
    id: z.string().min(1),
    title: z.string().min(1),
    hidden: z.boolean().optional(),
  });
  const posting = (id: string): Posting => {
    const built = buildPosting({
      provider: 'lever',
      tenant: 'globexsystems',
      sourceJobId: id,
      title: `Job ${id}`,
      company: 'Globex Systems',
      locations: ['Dubai'],
      workMode: null,
      employmentType: null,
      descriptionText: 'Run the network.',
      originalUrl: `https://jobs.lever.co/globexsystems/${id}`,
      applyUrl: null,
      requisitionId: null,
      publishedAt: null,
      updatedAt: null,
      compensation: null,
    });
    if (built === null) throw new Error('the test posting cannot be built');
    return built;
  };
  const map = (item: z.infer<typeof ItemSchema>): Posting | 'excluded' | null => {
    if (item.hidden === true) return 'excluded';
    return item.title === 'unusable' ? null : posting(item.id);
  };

  it('reads the id of a raw item without trusting its shape', () => {
    expect(rawItemId({ id: 'abc' })).toBe('abc');
    expect(rawItemId({ id: ' abc ' })).toBe('abc');
    expect(rawItemId({ id: 4012345101 })).toBe('4012345101');
    for (const raw of [
      null,
      undefined,
      'abc',
      7,
      [],
      {},
      { id: '' },
      { id: '   ' },
      { id: 0 },
      { id: -4 },
      { id: 1.5 },
      { id: Number.NaN },
      { id: { toString: () => 'x' } },
      { id: 'line\nbreak' },
      { id: 'x'.repeat(500) },
    ]) {
      expect(rawItemId(raw)).toBeNull();
    }
  });

  it('names skipped items, leaves excluded ones uncounted and keeps the first of a repeated id', () => {
    const collected = collectPostings(
      [
        { id: 'a', title: 'A' },
        { id: 'b', title: '' },
        { id: 'c', title: 'unusable' },
        { id: 'd', title: 'D', hidden: true },
        { title: 'no id' },
        'not an object',
        { id: 'a', title: 'A again' },
      ],
      ItemSchema,
      map,
    );
    expect(collected.postings.map((entry) => entry.sourceJobId)).toEqual(['a']);
    expect(collected.skipped).toBe(4);
    expect(collected.skippedIds).toEqual(['b', 'c']);
  });

  it('a complete listing keeps its validator; one with rejected items never does', () => {
    const complete = collectPostings([{ id: 'a', title: 'A' }], ItemSchema, map);
    expect(listingResult(complete, 'W/"v1"')).toEqual({
      status: 'ok',
      postings: [posting('a')],
      etag: 'W/"v1"',
      skipped: 0,
      skippedIds: [],
    });
    const partial = collectPostings(
      [
        { id: 'a', title: 'A' },
        { id: 'b', title: '' },
        { id: 'b', title: '' },
        // The same id as a posting that was kept: it is listed, so it is not named as skipped.
        { id: 'a', title: '' },
      ],
      ItemSchema,
      map,
    );
    expect(listingResult(partial, 'W/"v1"')).toMatchObject({
      status: 'ok',
      etag: null,
      skipped: 3,
      skippedIds: ['b'],
    });
  });

  it('an empty board is ok; a board whose items were all rejected is an error', () => {
    expect(listingResult(collectPostings([], ItemSchema, map), '"e"')).toMatchObject({
      status: 'ok',
      postings: [],
      etag: '"e"',
    });
    // Only excluded items: nothing is wrong with the answer, there is simply no public vacancy.
    expect(
      listingResult(collectPostings([{ id: 'd', title: 'D', hidden: true }], ItemSchema, map), '"e"'),
    ).toMatchObject({ status: 'ok', postings: [], etag: '"e"', skipped: 0 });
    const rejected = collectPostings(
      [{ id: 'b', title: '' }, { id: 'c', title: 'unusable' }, 17],
      ItemSchema,
      map,
    );
    expect(listingResult(rejected, '"e"')).toEqual({
      status: 'error',
      code: 'invalid_response',
      retryAfterSeconds: null,
      detail: 'all_items_rejected',
    });
  });
});

describe('buildPosting', () => {
  const draft = (overrides: Partial<PostingDraft> = {}): PostingDraft => ({
    provider: 'lever',
    tenant: 'globexsystems',
    sourceJobId: 'job-1',
    title: '  Network   Administrator ',
    company: 'Globex Systems',
    locations: ['Dubai'],
    workMode: 'onsite',
    employmentType: 'full_time',
    descriptionText: 'Run the network.',
    originalUrl: 'https://jobs.lever.co/globexsystems/job-1',
    applyUrl: 'https://jobs.lever.co/globexsystems/job-1/apply',
    requisitionId: null,
    publishedAt: new Date('2026-11-16T06:00:00.000Z'),
    updatedAt: null,
    compensation: { min: 1800000, max: 2400000, currency: 'INR', period: 'year' },
    ...overrides,
  });

  it('produces a posting that satisfies the contract', () => {
    const posting = buildPosting(draft());
    expect(posting).not.toBeNull();
    expect(PostingSchema.safeParse(posting).success).toBe(true);
    expect(posting).toMatchObject({
      provider: 'lever',
      tenant: 'globexsystems',
      sourceJobId: 'job-1',
      title: 'Network Administrator',
      locationText: 'Dubai',
      publishedAt: '2026-11-16T06:00:00.000Z',
      updatedAt: null,
      compensation: { min: 1800000, max: 2400000, currency: 'INR', period: 'year' },
      route: { type: 'native', evidence: { source: 'source_metadata' } },
    });
    expect(posting?.revision).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    ['an http original link', { originalUrl: 'http://jobs.lever.co/globexsystems/job-1' }],
    ['a javascript link', { originalUrl: 'javascript:alert(1)' }],
    ['a loopback link', { originalUrl: 'https://localhost/job-1' }],
    ['an address literal', { originalUrl: 'https://169.254.169.254/job-1' }],
    ['a link with credentials', { originalUrl: 'https://user:pw@jobs.lever.co/x' }],
    ['an over-long link', { originalUrl: `https://jobs.lever.co/${'a'.repeat(2100)}` }],
    ['an empty title', { title: '   ' }],
    ['an empty company', { company: '' }],
    ['an empty id', { sourceJobId: ' ' }],
    ['an over-long id', { sourceJobId: 'x'.repeat(129) }],
  ] satisfies [string, Partial<PostingDraft>][])('drops a posting with %s', (_label, overrides) => {
    expect(buildPosting(draft(overrides))).toBeNull();
  });

  it('removes an unusable apply link instead of storing it, and then claims no route', () => {
    for (const applyUrl of [
      'http://jobs.lever.co/globexsystems/job-1/apply',
      'https://intranet/apply',
      null,
    ]) {
      const posting = buildPosting(draft({ applyUrl }));
      expect(posting?.applyUrl).toBeNull();
      expect(posting?.route).toEqual({
        type: 'unknown',
        evidence: { source: 'none', detail: 'The source gave no usable apply link.' },
      });
    }
  });

  it('cuts over-long text to the contract limits and drops an unusable requisition id', () => {
    const posting = buildPosting(
      draft({
        title: 'T'.repeat(500),
        company: 'C'.repeat(500),
        descriptionText: 'd'.repeat(30_000),
        requisitionId: 'R'.repeat(200),
      }),
    );
    expect(posting?.title).toHaveLength(300);
    expect(posting?.company).toHaveLength(200);
    expect(posting?.descriptionText).toHaveLength(20_000);
    expect(posting?.requisitionId).toBeNull();
    expect(buildPosting(draft({ requisitionId: '  REQ-1042 ' }))?.requisitionId).toBe('REQ-1042');
    expect(buildPosting(draft({ requisitionId: '' }))?.requisitionId).toBeNull();
  });

  it('keeps the revision stable across timestamps and changes it with visible content', () => {
    const base = buildPosting(draft());
    const later = buildPosting(
      draft({ publishedAt: new Date('2026-12-01T00:00:00Z'), updatedAt: new Date('2026-12-02T00:00:00Z') }),
    );
    expect(later?.revision).toBe(base?.revision);
    const changes: Partial<PostingDraft>[] = [
      { title: 'Senior Network Administrator' },
      { descriptionText: 'Run the network!' },
      { locations: ['Abu Dhabi'] },
      { workMode: 'hybrid' },
      { employmentType: 'contract' },
      { applyUrl: 'https://careers.globex.example/apply/1' },
      { requisitionId: 'REQ-7' },
      { compensation: { min: 1800000, max: 2500000, currency: 'INR', period: 'year' } },
      { compensation: null },
      { company: 'Globex' },
    ];
    const revisions = new Set(changes.map((change) => buildPosting(draft(change))?.revision));
    expect(revisions.size).toBe(changes.length);
    expect(revisions.has(base?.revision)).toBe(false);
  });

  it('hashes exactly the content that was given', () => {
    const posting = buildPosting(draft());
    if (posting === null) throw new Error('expected a posting');
    expect(postingRevision(posting)).toBe(posting.revision);
  });
});

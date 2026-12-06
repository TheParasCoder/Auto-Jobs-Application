// The staging stack reaches the fixtures at http://fixtures:8790, a name that exists only inside the
// deployment's private network. This file proves that every adapter hands the hardened fetch what it
// needs to accept that address, and that none of it is possible in production.
//
// The name cannot be resolved on a test machine, so the hardened fetch is replaced by a stand-in
// that applies the real URL rules (`assertSafeUrl`) to exactly the URL and options it was given.
import type * as Platform from '@jaa/platform';
import { assertSafeUrl, createTestLogger, isSafeFetchError, sha256Hex, systemClock } from '@jaa/platform';
import type { SafeFetchOptions, SafeFetchResponse } from '@jaa/platform';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { noWaitSleep } from '../http/sleep';
import { createSampleEmployerAdapter } from '../sample-employer/adapter';
import type {
  BoardRef,
  JobRef,
  ProviderContext,
  ProviderEnvironment,
  ProviderRegistry,
  SubmitRequest,
} from '../types';
import { createProviderRegistry, providerHosts } from './registry';

const transport = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock('@jaa/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof Platform>()),
  safeFetch: transport.safeFetch,
}));

interface Call {
  url: string;
  options: SafeFetchOptions;
}
const calls: Call[] = [];

function answer(status: number, body: unknown): SafeFetchResponse {
  const bytes = new Uint8Array(Buffer.from(JSON.stringify(body), 'utf8'));
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    bytes,
    redirects: 0,
    ok: status >= 200 && status < 300,
    text: () => Buffer.from(bytes).toString('utf8'),
    json: () => body,
  };
}

const ACCEPTED = { status: 'accepted', receipt: { id: 'rcpt_1', acceptedAt: '2026-12-06T08:00:00.000Z' } };

/** What the fixture service would answer, by path. */
function fixtureAnswer(url: string, options: SafeFetchOptions): SafeFetchResponse {
  const { pathname } = new URL(url);
  if (pathname.startsWith('/feeds/lever/')) return answer(200, []);
  if (pathname.startsWith('/feeds/')) return answer(200, { jobs: [] });
  if (pathname.endsWith('/form')) {
    return answer(200, { jobId: 'se-1002', formRevision: 'r-3f6c0a91b2d4', questions: [] });
  }
  if (options.method === 'POST') return answer(201, ACCEPTED);
  if (pathname.includes('/by-idempotency-key/')) return answer(200, ACCEPTED);
  return answer(200, { jobs: [] });
}

beforeEach(() => {
  calls.length = 0;
  transport.safeFetch.mockReset();
  transport.safeFetch.mockImplementation((url: string, options: SafeFetchOptions) => {
    try {
      // The rules a real request meets, with the options this package passed.
      assertSafeUrl(url, options);
    } catch (error) {
      if (isSafeFetchError(error)) error.requestWritten = false;
      return Promise.reject(error instanceof Error ? error : new Error('refused'));
    }
    calls.push({ url, options });
    return Promise.resolve(fixtureAnswer(url, options));
  });
});

const logger = createTestLogger();
const contextFor = (environment: ProviderEnvironment): ProviderContext => ({
  clock: systemClock,
  logger,
  environment,
});
const registryFor = (environment: ProviderEnvironment): ProviderRegistry =>
  createProviderRegistry(environment, {
    feeds: { sleep: noWaitSleep },
    sampleEmployer: { sleep: noWaitSleep },
  });

const board = (provider: BoardRef['provider'], tenant: string): BoardRef => ({
  id: null,
  provider,
  tenant,
  companyName: 'Acme Networks',
  region: null,
  etag: null,
});
const job: JobRef = { provider: 'sample_employer', tenant: 'acme-demo', sourceJobId: 'se-1002' };
const cv = new Uint8Array(Buffer.from('%PDF-1.7 synthetic CV of an invented person', 'utf8'));
const submitRequest: SubmitRequest = {
  job,
  idempotencyKey: `jaa-${'0f1e2d3c'.repeat(5)}`,
  formRevision: 'r-3f6c0a91b2d4',
  answers: [{ questionId: 'relocation', value: 'yes' }],
  candidate: { fullName: 'Asha Verma', email: 'asha.verma@example.com', phone: '+91 98765 43210' },
  resume: { filename: 'cv.pdf', sha256: sha256Hex(cv), bytes: cv },
  timeoutMs: 5_000,
};

/** The values of deploy/env.example, as core derives them from FIXTURES_BASE_URL=http://fixtures:8790. */
const STAGING: ProviderEnvironment = {
  env: 'staging',
  feedsBaseUrl: 'http://fixtures:8790/feeds',
  sampleEmployerBaseUrl: 'http://fixtures:8790/sample-employer',
  sampleEmployerApiKey: 'se-staging-key-not-a-secret',
};

describe('staging: the fixture service at http://fixtures:8790', () => {
  it('every provider call is made instead of being refused', async () => {
    const registry = registryFor(STAGING);
    const ctx = contextFor(STAGING);
    expect(providerHosts(registry, STAGING)).toEqual(['fixtures:8790']);

    for (const [provider, tenant] of [
      ['greenhouse', 'acmenetworks'],
      ['lever', 'globexsystems'],
      ['ashby', 'initech'],
      ['sample_employer', 'acme-demo'],
    ] as const) {
      const adapter = registry.get(provider);
      // Used to be `error / blocked / scheme_not_allowed` for every board.
      expect(await adapter?.discover?.(ctx, board(provider, tenant)), provider).toMatchObject({
        status: 'ok',
        postings: [],
      });
    }
    const sample = registry.get('sample_employer');
    expect(await sample?.readQuestions?.(ctx, job)).toMatchObject({ status: 'ok' });
    // Used to be `not_sent / scheme_not_allowed`, re-queued until the attempts ran out.
    expect(await sample?.submit?.(ctx, submitRequest)).toMatchObject({
      outcome: 'accepted',
      receipt: { providerReceiptId: 'rcpt_1' },
    });
    expect(
      await sample?.reconcile?.(ctx, { job, idempotencyKey: submitRequest.idempotencyKey, timeoutMs: 5_000 }),
    ).toMatchObject({
      status: 'accepted',
    });

    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      '/feeds/greenhouse/v1/boards/acmenetworks/jobs',
      '/feeds/lever/v0/postings/globexsystems',
      '/feeds/ashby/posting-api/job-board/initech',
      '/sample-employer/api/v1/tenants/acme-demo/jobs',
      '/sample-employer/api/v1/tenants/acme-demo/jobs/se-1002/form',
      '/sample-employer/api/v1/tenants/acme-demo/jobs/se-1002/applications',
      `/sample-employer/api/v1/tenants/acme-demo/applications/by-idempotency-key/${submitRequest.idempotencyKey}`,
    ]);
    for (const { url, options } of calls) {
      expect(new URL(url).origin).toBe('http://fixtures:8790');
      expect(options.allowedHosts).toEqual(['fixtures:8790']);
      expect(options.trustedInternalOrigins).toEqual(['http://fixtures:8790']);
      expect(options.maxRedirects).toBe(0);
      // The same request without the trusted origin is what the hardened fetch refuses.
      const withoutTrust = { ...options, trustedInternalOrigins: [] };
      expect(() => assertSafeUrl(url, withoutTrust)).toThrow(
        expect.objectContaining({ code: 'scheme_not_allowed' }),
      );
    }
  });

  it('trusts the fixture origin only: no other internal service becomes reachable', async () => {
    const registry = registryFor(STAGING);
    await registry.get('greenhouse')?.discover?.(contextFor(STAGING), board('greenhouse', 'acmenetworks'));
    const options = calls[0]?.options;
    if (options === undefined) throw new Error('no request was made');
    for (const url of [
      'http://fixtures:8791/feeds/greenhouse',
      'http://db:5432/',
      'http://objectstore:7070/',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.5:8790/feeds',
      'https://www.linkedin.com/jobs/',
    ]) {
      expect(() => assertSafeUrl(url, options), url).toThrow();
    }
  });
});

describe('production: no fixture address and no trusted internal origin, whatever is configured', () => {
  it('requests the real provider hosts over https without any fixture allowance', async () => {
    const production: ProviderEnvironment = {
      env: 'production',
      feedsBaseUrl: null,
      sampleEmployerBaseUrl: null,
      sampleEmployerApiKey: null,
    };
    transport.safeFetch.mockImplementation((url: string, options: SafeFetchOptions) => {
      assertSafeUrl(url, options);
      calls.push({ url, options });
      return Promise.resolve(
        new URL(url).hostname.includes('lever') ? answer(200, []) : answer(200, { jobs: [] }),
      );
    });
    const registry = registryFor(production);
    expect(registry.get('sample_employer')).toBeNull();
    for (const [provider, tenant] of [
      ['greenhouse', 'acmenetworks'],
      ['lever', 'globexsystems'],
      ['ashby', 'initech'],
    ] as const) {
      expect(
        await registry.get(provider)?.discover?.(contextFor(production), board(provider, tenant)),
      ).toMatchObject({ status: 'ok' });
    }
    expect(calls.map((call) => new URL(call.url).origin)).toEqual([
      'https://boards-api.greenhouse.io',
      'https://api.lever.co',
      'https://api.ashbyhq.com',
    ]);
    for (const { options } of calls) {
      expect(options.allowLoopbackHttp).toBe(false);
      expect(options.trustedInternalOrigins ?? []).toEqual([]);
      expect(options.trustedFixtureOrigins ?? []).toEqual([]);
    }
  });

  it('refuses the staging addresses before anything is requested', async () => {
    const production: ProviderEnvironment = { ...STAGING, env: 'production' };
    const registry = registryFor(production);
    const ctx = contextFor(production);
    expect(registry.get('sample_employer')).toBeNull();
    expect(() => providerHosts(registry, production)).toThrow(
      expect.objectContaining({ code: 'feature_disabled' }),
    );
    const refused = { name: 'AppError', code: 'feature_disabled' };
    for (const provider of ['greenhouse', 'lever', 'ashby'] as const) {
      await expect(
        registry.get(provider)?.discover?.(ctx, board(provider, 'acmenetworks')),
      ).rejects.toMatchObject(refused);
    }
    // Even an adapter somebody builds by hand refuses every method.
    const sample = createSampleEmployerAdapter({ sleep: noWaitSleep });
    await expect(sample.discover?.(ctx, board('sample_employer', 'acme-demo'))).rejects.toMatchObject(
      refused,
    );
    await expect(sample.readQuestions?.(ctx, job)).rejects.toMatchObject(refused);
    await expect(sample.submit?.(ctx, submitRequest)).rejects.toMatchObject(refused);
    await expect(
      sample.reconcile?.(ctx, { job, idempotencyKey: submitRequest.idempotencyKey, timeoutMs: 5_000 }),
    ).rejects.toMatchObject(refused);
    expect(transport.safeFetch).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });
});

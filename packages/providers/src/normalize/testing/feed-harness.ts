import { startFeedServer } from '@jaa/fixtures/feeds';
import type { FeedProvider, FeedServer } from '@jaa/fixtures/feeds';
import type { Posting } from '@jaa/contracts';
import { createTestLogger, FakeClock } from '@jaa/platform';

import type { Sleep } from '../../http/sleep';
import type { BoardRef, DiscoverResult, ProviderContext, ProviderEnvironment } from '../../types';

export interface FeedHarness {
  server: FeedServer;
  clock: FakeClock;
  logger: ReturnType<typeof createTestLogger>;
  environment: ProviderEnvironment;
  ctx: ProviderContext;
  /** A sleep that records the pause and advances the fake clock instead of waiting. */
  sleep: Sleep;
  sleeps: number[];
  board(provider: FeedProvider, tenant: string, extra?: Partial<BoardRef>): BoardRef;
  /** Requests the fixture server saw for one board's listing. */
  requests(provider: FeedProvider, tenant: string): number;
  close(): Promise<void>;
}

const COMPANIES: Record<string, string> = {
  'greenhouse/acmenetworks': 'Acme Networks',
  'lever/globexsystems': 'Globex Systems',
  'lever/umbrella-offline': 'Umbrella Facilities',
  'ashby/initech': 'Initech',
  'ashby/globex': 'Globex Systems',
};

/** The provider feed fixtures on a loopback port plus a context whose time only moves through `sleep`. */
export async function startFeedHarness(): Promise<FeedHarness> {
  const server = await startFeedServer();
  const clock = new FakeClock('2026-12-06T08:00:00.000Z');
  const logger = createTestLogger();
  const sleeps: number[] = [];
  const environment: ProviderEnvironment = {
    env: 'test',
    feedsBaseUrl: server.url,
    sampleEmployerBaseUrl: null,
    sampleEmployerApiKey: null,
  };
  return {
    server,
    clock,
    logger,
    environment,
    ctx: { clock, logger, environment },
    sleeps,
    sleep: (ms) => {
      sleeps.push(ms);
      clock.advance(ms);
      return Promise.resolve();
    },
    board: (provider, tenant, extra = {}) => ({
      id: null,
      provider,
      tenant,
      companyName: COMPANIES[`${provider}/${tenant}`] ?? 'Example Company',
      region: null,
      etag: null,
      ...extra,
    }),
    requests: (provider, tenant) =>
      server.control
        .requestLog()
        .filter((entry) => entry.path.startsWith(`/${provider}/`) && entry.path.includes(`/${tenant}`))
        .length,
    close: () => server.close(),
  };
}

export function expectOk(result: DiscoverResult): Extract<DiscoverResult, { status: 'ok' }> {
  if (result.status !== 'ok') throw new Error(`expected an ok listing, got ${JSON.stringify(result)}`);
  return result;
}

export function byId(postings: readonly Posting[], id: string): Posting {
  const posting = postings.find((entry) => entry.sourceJobId === id);
  if (posting === undefined) throw new Error(`posting ${id} is missing`);
  return posting;
}

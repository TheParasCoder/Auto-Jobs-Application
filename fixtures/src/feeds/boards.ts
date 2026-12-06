import ashbyGlobex from './data/ashby.globex.json' with { type: 'json' };
import ashbyInitech from './data/ashby.initech.json' with { type: 'json' };
import greenhouseAcmenetworks from './data/greenhouse.acmenetworks.json' with { type: 'json' };
import leverGlobexsystems from './data/lever.globexsystems.json' with { type: 'json' };

export const FEED_PROVIDERS = ['greenhouse', 'lever', 'ashby'] as const;
export type FeedProvider = (typeof FEED_PROVIDERS)[number];

/** One posting exactly as the provider's public API returns it. Deliberately untyped: consumers must validate. */
export type FeedPosting = Record<string, unknown>;

export interface FeedBoardFixture {
  readonly provider: FeedProvider;
  /** Greenhouse board token, Lever site or Ashby job-board name. */
  readonly tenant: string;
  /** Lever and Ashby payloads carry no company name: it comes from the board record. */
  readonly companyName: string;
  readonly postings: readonly FeedPosting[];
  /** A board that answers this status on every request until `healBoard` is called. */
  readonly alwaysFailsWith: number | null;
}

/** The stable id of a posting as the adapters see it: Greenhouse numeric `id` as a string, Lever / Ashby `id`. */
export function feedPostingId(posting: FeedPosting): string | null {
  const id = posting['id'];
  if (typeof id === 'string' && id !== '') return id;
  if (typeof id === 'number' && Number.isSafeInteger(id)) return String(id);
  return null;
}

/** Mount points of the three providers below the feed root. An adapter's fixture base URL is `server.url + prefix`. */
export const FEED_PROVIDER_PREFIX = {
  greenhouse: '/greenhouse',
  lever: '/lever',
  ashby: '/ashby',
} as const satisfies Record<FeedProvider, string>;

/** The listing path of a board below the feed root (the provider's real path behind its prefix). */
export function feedListingPath(provider: FeedProvider, tenant: string): string {
  const board = encodeURIComponent(tenant);
  switch (provider) {
    case 'greenhouse':
      return `${FEED_PROVIDER_PREFIX.greenhouse}/v1/boards/${board}/jobs`;
    case 'lever':
      return `${FEED_PROVIDER_PREFIX.lever}/v0/postings/${board}`;
    case 'ashby':
      return `${FEED_PROVIDER_PREFIX.ashby}/posting-api/job-board/${board}`;
  }
}

function jobsOf(document: { jobs: unknown[] }): FeedPosting[] {
  return document.jobs as FeedPosting[];
}

export const FEED_BOARDS: readonly FeedBoardFixture[] = [
  {
    provider: 'greenhouse',
    tenant: 'acmenetworks',
    companyName: 'Acme Networks',
    postings: jobsOf(greenhouseAcmenetworks),
    alwaysFailsWith: null,
  },
  {
    provider: 'lever',
    tenant: 'globexsystems',
    companyName: 'Globex Systems',
    postings: leverGlobexsystems,
    alwaysFailsWith: null,
  },
  {
    provider: 'ashby',
    tenant: 'initech',
    companyName: 'Initech',
    postings: jobsOf(ashbyInitech),
    alwaysFailsWith: null,
  },
  {
    provider: 'ashby',
    tenant: 'globex',
    companyName: 'Globex Systems',
    postings: jobsOf(ashbyGlobex),
    alwaysFailsWith: null,
  },
  {
    provider: 'lever',
    tenant: 'umbrella-offline',
    companyName: 'Umbrella Facilities',
    postings: [],
    alwaysFailsWith: 503,
  },
];

/**
 * Posting ids that tests and demos refer to by meaning. Every value exists in the data files
 * (checked by the data test), so a rename there cannot silently break a scenario.
 */
export const FEED_SCENARIOS = {
  /** Greenhouse posting carrying `REQ-1042`: auto-merges with sample employer job `se-1001` (company + requisition id). */
  sharedRequisition: {
    provider: 'greenhouse',
    tenant: 'acmenetworks',
    id: '4012345101',
    requisitionId: 'REQ-1042',
  },
  /**
   * Two sources, one apply URL (auto-merge by canonical URL): the Ashby posting's `applyUrl` is the
   * Lever posting's `applyUrl` plus a `utm_source` tracking parameter.
   */
  sharedApplyUrl: {
    canonicalApplyUrl: 'https://jobs.lever.co/globexsystems/7a1c2e54-3b6d-4f80-9a21-5c0e8d7f1a03/apply',
    first: { provider: 'lever', tenant: 'globexsystems', id: '7a1c2e54-3b6d-4f80-9a21-5c0e8d7f1a03' },
    second: { provider: 'ashby', tenant: 'globex', id: 'c58e1b7d-92a3-4d6f-b014-7e3f5a8c2d02' },
  },
  /** Same company, title and location on two boards with no shared reliable id: offered for a manual merge only. */
  probableDuplicate: {
    first: { provider: 'lever', tenant: 'globexsystems', id: '7a1c2e54-3b6d-4f80-9a21-5c0e8d7f1a01' },
    second: { provider: 'ashby', tenant: 'globex', id: 'c58e1b7d-92a3-4d6f-b014-7e3f5a8c2d01' },
  },
  /** Roles a network / IT support candidate must not be matched with. */
  unrelated: [
    { provider: 'greenhouse', tenant: 'acmenetworks', id: '4012345105', title: 'Accountant' },
    {
      provider: 'lever',
      tenant: 'globexsystems',
      id: '7a1c2e54-3b6d-4f80-9a21-5c0e8d7f1a04',
      title: 'Marketing Manager',
    },
    { provider: 'ashby', tenant: 'initech', id: 'b3d9f6a2-18c4-4e7b-8f35-2a6c9e0d4b04', title: 'Chef' },
  ],
  /** Ashby posting with compensation in AED per month. */
  aedMonthlyCompensation: {
    provider: 'ashby',
    tenant: 'initech',
    id: 'b3d9f6a2-18c4-4e7b-8f35-2a6c9e0d4b01',
  },
  /** Lever posting with a salary range in INR per year. */
  inrYearlySalary: { provider: 'lever', tenant: 'globexsystems', id: '7a1c2e54-3b6d-4f80-9a21-5c0e8d7f1a03' },
  /** The board that always answers 503 (partial source error in the demo). */
  offlineBoard: { provider: 'lever', tenant: 'umbrella-offline', status: 503 },
} as const;

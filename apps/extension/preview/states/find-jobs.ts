// Dev-only: extra answers for the Jobs screen in the preview. Each state starts from the "jobs"
// scenario of ../scenarios.ts and replaces the answers of a few GET routes. Plain data (no DOM, no
// fetch), so the screenshot tooling can inject it into the page; the values are made up.
import type {
  JobDetail,
  JobSummary,
  MatchResult,
  SearchResult,
  SearchRun,
  Signal,
  SourceBoard,
} from '@jaa/contracts';

export interface PreviewRoute {
  method: 'GET';
  /** Regular expression source matched against the URL path. */
  path: string;
  status: number;
  body: unknown;
}

export interface PreviewState {
  /** The scenario of ../scenarios.ts this state starts from. */
  base: 'jobs';
  description: string;
  routes: PreviewRoute[];
}

const NOW = '2026-12-06T09:00:00.000Z';
const RUN_ID = '7b0c3f3e-2c57-4d0c-9c61-3f6f1f6f0a01';
const BOARD_A = '1d1b6c1e-7f0a-4b1e-8a55-2f1f0c2d3a01';
const BOARD_B = '1d1b6c1e-7f0a-4b1e-8a55-2f1f0c2d3a02';
const jobId = (n: number): string => `3a2f9a51-0d55-4a0e-9d3b-6f0a7c1e5b0${n}`;

const signal = (matched: string[] = [], known = true): Signal => ({
  known,
  score: known ? 0.8 : null,
  weight: 20,
  explanation: 'preview',
  matched,
  missing: [],
});

const match = (
  score: number,
  chips: { skills?: string[]; place?: string; years?: string },
  overrides: Partial<MatchResult> = {},
): MatchResult => ({
  relevant: true,
  score,
  coverage: 0.8,
  signals: {
    skills: signal(chips.skills ?? []),
    title: signal(),
    location: signal(chips.place === undefined ? [] : [chips.place]),
    experience: signal(chips.years === undefined ? [] : [chips.years]),
    compensation: signal([], false),
  },
  classification: score >= 75 ? 'ready' : 'needs_review',
  reasons: ['Your title matches', 'Most skills are on your CV'],
  missingRequirements: [],
  dealBreakers: [],
  autoEligible: false,
  autoBlockers: ['This employer has not allowed automatic sending'],
  ...overrides,
});

const job = (n: number, title: string, company: string, overrides: Partial<JobSummary> = {}): JobSummary => ({
  id: jobId(n),
  title,
  company,
  locationText: 'Dubai, UAE',
  city: 'Dubai',
  country: 'AE',
  workMode: 'hybrid',
  employmentType: 'full_time',
  compensation: null,
  route: { type: 'native', evidence: { source: 'source_metadata', detail: 'apply link stays on the board' } },
  status: 'active',
  sourceKind: 'feed',
  publishedAt: '2026-12-03T09:00:00.000Z',
  lastSeenAt: NOW,
  ...overrides,
});

const result = (
  jobSummary: JobSummary,
  matchResult: MatchResult,
  overrides: Partial<SearchResult> = {},
): SearchResult => ({
  job: jobSummary,
  match: matchResult,
  application: null,
  probableDuplicateOf: null,
  sourceLabel: 'feed',
  aliasCount: 1,
  ...overrides,
});

const RICH: SearchResult[] = [
  result(
    job(1, 'Network Security Engineer', 'Northwind Labs'),
    match(86, { skills: ['Fortinet', 'Cisco ASA'], place: 'Dubai', years: '5+ years' }),
  ),
  result(
    job(2, 'IT Support Engineer', 'Blue Harbor', {
      workMode: 'onsite',
      route: { type: 'external', evidence: { source: 'source_metadata', detail: 'company careers site' } },
    }),
    match(71, { skills: ['Active Directory'], place: 'Dubai' }),
    { application: { id: '9c4d2b7a-5e1f-4c3a-8b2d-1a0f9e8d7c01', status: 'shortlisted' } },
  ),
  result(
    job(3, 'Helpdesk Team Lead', 'Contoso Retail', { workMode: 'remote', locationText: 'Abu Dhabi, UAE' }),
    match(58, { skills: ['ITIL'], years: '3+ years' }),
    { probableDuplicateOf: job(4, 'Help Desk Lead', 'Contoso Retail', { locationText: 'Abu Dhabi' }) },
  ),
  result(
    job(5, 'Systems Administrator', 'Fabrikam', { status: 'stale' }),
    match(44, {}, { classification: 'excluded', dealBreakers: ['Fabrikam is on your skip list'] }),
  ),
];

/** The job view of the first rich result. */
const DETAIL: JobDetail = {
  ...job(1, 'Network Security Engineer', 'Northwind Labs'),
  descriptionText:
    'Keep our offices and cloud networks safe.\nYou look after Fortinet and Cisco ASA firewalls.\nFive years of experience expected.',
  originalUrl: 'https://boards.greenhouse.io/northwind/jobs/4012345',
  applyUrl: 'https://boards.greenhouse.io/northwind/jobs/4012345#app',
  requisitionId: 'NW-118',
  sourceRoute: {
    type: 'native',
    evidence: { source: 'source_metadata', detail: 'apply link stays on the board' },
  },
  routeLabel: null,
  sources: [
    {
      provider: 'greenhouse',
      tenant: 'northwind',
      sourceJobId: '4012345',
      boardId: BOARD_A,
      url: 'https://boards.greenhouse.io/northwind/jobs/4012345',
      lastSeenAt: NOW,
    },
  ],
  firstSeenAt: '2026-12-01T09:00:00.000Z',
  missingSince: null,
  expiredAt: null,
  mergedIntoJobId: null,
  application: null,
  autoEligibility: { eligible: false, blockers: ['This employer has not allowed automatic sending'] },
};

const detailRoute: PreviewRoute = {
  method: 'GET',
  path: `^/v1/jobs/${jobId(1)}$`,
  status: 200,
  body: DETAIL,
};

const run = (overrides: Partial<SearchRun> = {}): SearchRun => ({
  id: RUN_ID,
  status: 'completed',
  params: {
    routeFilter: 'all',
    boardIds: 'all',
    titles: ['IT Support Engineer'],
    titlesSource: 'explicit',
    locations: [{ city: 'Dubai', country: 'AE' }],
    preferences: {
      targetTitles: ['IT Support Engineer', 'Network Engineer'],
      useSuggestedTitles: true,
      locations: [{ city: 'Dubai', country: 'AE' }],
      workModes: [],
      employmentTypes: [],
      relocation: { willing: 'unknown' },
      market: { country: null, currency: null },
      routeFilter: 'all',
      rankingWeights: { skills: 40, title: 25, location: 15, experience: 10, compensation: 10 },
      hardRules: {
        compensationMinimum: false,
        locationRequired: false,
        workModeRequired: false,
        excludeCompanies: [],
        excludeKeywords: [],
        sponsorshipUnavailableIsDealBreaker: false,
      },
      sources: { boardIds: 'all' },
      autoApply: { perRunCap: 5, perDayCap: 10 },
    },
  },
  counts: { postingsFound: 14, uniqueMatches: 9, ready: 4, needsReview: 3, excluded: 2 },
  coverage: [{ boardId: BOARD_A, state: 'fresh', lastSuccessAt: NOW, errorCode: null }],
  createdAt: NOW,
  startedAt: NOW,
  finishedAt: NOW,
  errorCode: null,
  ...overrides,
});

const board = (id: string, companyName: string, overrides: Partial<SourceBoard> = {}): SourceBoard => ({
  id,
  provider: 'greenhouse',
  companyName,
  enabled: true,
  isFixture: false,
  postingCount: 42,
  coverage: { state: 'fresh', lastSuccessAt: NOW, errorCode: null },
  ...overrides,
});

const ZERO = { postingsFound: 0, uniqueMatches: 0, ready: 0, needsReview: 0, excluded: 0 };

const runRoutes = (searchRun: SearchRun | null, items: SearchResult[] = []): PreviewRoute[] => [
  { method: 'GET', path: '^/v1/searches/latest$', status: 200, body: { run: searchRun } },
  { method: 'GET', path: '^/v1/searches/[^/]+/results$', status: 200, body: { items, nextCursor: null } },
  { method: 'GET', path: '^/v1/searches/[^/]+$', status: 200, body: searchRun },
];

export const FIND_JOBS_STATES = {
  'jobs-rich': {
    base: 'jobs',
    description: 'Results with every kind of card: great, good with Saved, look-alike, not a fit.',
    routes: [...runRoutes(run(), RICH), detailRoute],
  },
  'jobs-first': {
    base: 'jobs',
    description: 'No search yet.',
    routes: runRoutes(null),
  },
  'jobs-running': {
    base: 'jobs',
    description: 'A search is running.',
    routes: runRoutes(run({ status: 'running', counts: ZERO, finishedAt: null })),
  },
  'jobs-empty': {
    base: 'jobs',
    description: 'The search found nothing: "Try a wider place".',
    routes: runRoutes(run({ counts: ZERO }), []),
  },
  'jobs-partial': {
    base: 'jobs',
    description: 'One job list did not answer.',
    routes: [
      ...runRoutes(
        run({
          status: 'partial',
          coverage: [
            { boardId: BOARD_A, state: 'fresh', lastSuccessAt: NOW, errorCode: null },
            { boardId: BOARD_B, state: 'failed', lastSuccessAt: null, errorCode: 'provider_unavailable' },
          ],
        }),
        RICH.slice(0, 2),
      ),
      {
        method: 'GET',
        path: '^/v1/sources$',
        status: 200,
        body: {
          boards: [
            board(BOARD_A, 'Northwind Labs'),
            board(BOARD_B, 'Blue Harbor', {
              provider: 'lever',
              postingCount: 7,
              coverage: { state: 'failed', lastSuccessAt: null, errorCode: 'provider_unavailable' },
            }),
          ],
        },
      },
    ],
  },
  'jobs-portal-only': {
    base: 'jobs',
    description: 'No employer job list is switched on: only the job sites.',
    routes: [
      ...runRoutes(null),
      {
        method: 'GET',
        path: '^/v1/sources$',
        status: 200,
        body: { boards: [board(BOARD_A, 'Northwind Labs', { enabled: false })] },
      },
    ],
  },
} satisfies Record<string, PreviewState>;

export type FindJobsState = keyof typeof FIND_JOBS_STATES;

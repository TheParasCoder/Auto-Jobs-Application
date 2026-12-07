// Test support for the Find Jobs screen: a small in-memory server behind the shell's fake fetch, and
// a render helper that supplies the shell context. Not imported by the screen itself.
import { render, type RenderResult } from '@testing-library/react';
import { vi } from 'vitest';
import type {
  Application,
  AutoApplyState,
  AutoRunPreview,
  Counters,
  JobDetail,
  JobSummary,
  MatchResult,
  Me,
  Portal,
  Preferences,
  SearchResult,
  SearchRun,
  Signal,
  SourceBoard,
} from '@jaa/contracts';
import {
  apiError,
  installFakeApi,
  json,
  tokens,
  type FakeApi,
  type RecordedRequest,
} from '../../../../test/fake-api';
import { LiveRegion } from '../../../components';
import { ShellContext, type Shell } from '../../../state/shell';
import { FindJobsScreen } from '..';

export const IDS = {
  run: '7b0c3f3e-2c57-4d0c-9c61-3f6f1f6f0a01',
  run2: '7b0c3f3e-2c57-4d0c-9c61-3f6f1f6f0a02',
  boardA: '1d1b6c1e-7f0a-4b1e-8a55-2f1f0c2d3a01',
  boardB: '1d1b6c1e-7f0a-4b1e-8a55-2f1f0c2d3a02',
  job1: '3a2f9a51-0d55-4a0e-9d3b-6f0a7c1e5b01',
  job2: '3a2f9a51-0d55-4a0e-9d3b-6f0a7c1e5b02',
  job3: '3a2f9a51-0d55-4a0e-9d3b-6f0a7c1e5b03',
  manualJob: '3a2f9a51-0d55-4a0e-9d3b-6f0a7c1e5b09',
  app1: '9c4d2b7a-5e1f-4c3a-8b2d-1a0f9e8d7c01',
} as const;

export const me: Me = {
  user: tokens('x').user,
  onboarding: {
    hasParsedCv: true,
    activeCvId: '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11',
    hasApprovedProfile: true,
    questionnaireComplete: true,
    complete: true,
  },
  env: 'test',
  features: { submissionsEnabled: true, devAuth: true },
};

export const preferences = (overrides: Partial<Preferences> = {}): Preferences => ({
  targetTitles: ['Backend Engineer', 'Platform Engineer'],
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
  ...overrides,
});

export const board = (overrides: Partial<SourceBoard> = {}): SourceBoard => ({
  id: IDS.boardA,
  provider: 'greenhouse',
  companyName: 'Northwind Labs',
  enabled: true,
  isFixture: false,
  postingCount: 42,
  coverage: { state: 'fresh', lastSuccessAt: '2026-12-06T08:00:00.000Z', errorCode: null },
  ...overrides,
});

export const portal = (overrides: Partial<Portal> = {}): Portal => ({
  id: 'linkedin',
  name: 'LinkedIn',
  homeUrl: 'https://www.linkedin.com/jobs/',
  searchUrl: 'https://www.linkedin.com/jobs/search/?keywords=Backend%20Engineer',
  instructions: [
    'Sign in on the portal yourself.',
    'Search for your title.',
    'Copy the link of a job you like.',
  ],
  policyNote: 'Opened for you only. Nothing is read or sent on this site.',
  mode: 'handoff_only',
  ...overrides,
});

export const fourPortals = (): Portal[] => [
  portal(),
  portal({ id: 'indeed', name: 'Indeed', homeUrl: 'https://www.indeed.com/', searchUrl: null }),
  portal({ id: 'naukri', name: 'Naukri', homeUrl: 'https://www.naukri.com/', searchUrl: null }),
  portal({ id: 'naukrigulf', name: 'Naukrigulf', homeUrl: 'https://www.naukrigulf.com/', searchUrl: null }),
];

export const job = (overrides: Partial<JobSummary> = {}): JobSummary => ({
  id: IDS.job1,
  title: 'Senior Backend Engineer',
  company: 'Northwind Labs',
  locationText: 'Dubai, UAE',
  city: 'Dubai',
  country: 'AE',
  workMode: 'hybrid',
  employmentType: 'full_time',
  compensation: { min: 25000, max: 32000, currency: 'AED', period: 'month' },
  route: {
    type: 'native',
    evidence: { source: 'source_metadata', detail: 'apply link stays on the board host' },
  },
  status: 'active',
  sourceKind: 'feed',
  publishedAt: '2026-12-01T09:00:00.000Z',
  lastSeenAt: '2026-12-06T08:00:00.000Z',
  ...overrides,
});

const signal = (overrides: Partial<Signal> = {}): Signal => ({
  known: true,
  score: 0.8,
  weight: 20,
  explanation: 'ok',
  matched: [],
  missing: [],
  ...overrides,
});

export const match = (overrides: Partial<MatchResult> = {}): MatchResult => ({
  relevant: true,
  score: 82.5,
  coverage: 0.7,
  signals: {
    skills: signal(),
    title: signal(),
    location: signal(),
    experience: signal(),
    compensation: signal({ known: false, score: null }),
  },
  classification: 'ready',
  reasons: ['Title matches Backend Engineer', '4 of 5 required skills are on your CV'],
  missingRequirements: ['Kubernetes'],
  dealBreakers: [],
  autoEligible: false,
  autoBlockers: ['No submit permission for this employer'],
  ...overrides,
});

export const result = (overrides: Partial<SearchResult> = {}): SearchResult => ({
  job: job(),
  match: match(),
  application: null,
  probableDuplicateOf: null,
  sourceLabel: 'feed',
  aliasCount: 1,
  ...overrides,
});

export const searchRun = (overrides: Partial<SearchRun> = {}): SearchRun => ({
  id: IDS.run,
  status: 'completed',
  params: {
    routeFilter: 'all',
    boardIds: 'all',
    titles: ['Backend Engineer'],
    titlesSource: 'explicit',
    locations: [{ city: 'Dubai', country: 'AE' }],
    preferences: preferences(),
  },
  counts: { postingsFound: 14, uniqueMatches: 9, ready: 4, needsReview: 3, excluded: 2 },
  coverage: [
    { boardId: IDS.boardA, state: 'fresh', lastSuccessAt: '2026-12-06T08:00:00.000Z', errorCode: null },
  ],
  createdAt: '2026-12-06T09:00:00.000Z',
  startedAt: '2026-12-06T09:00:01.000Z',
  finishedAt: '2026-12-06T09:00:05.000Z',
  errorCode: null,
  ...overrides,
});

export const jobDetail = (overrides: Partial<JobDetail> = {}): JobDetail => ({
  ...job(),
  descriptionText: 'Build and run our payment services.\nFive years of experience expected.',
  originalUrl: 'https://boards.greenhouse.io/northwind/jobs/123',
  applyUrl: 'https://boards.greenhouse.io/northwind/jobs/123#app',
  requisitionId: 'REQ-77',
  sourceRoute: {
    type: 'native',
    evidence: { source: 'source_metadata', detail: 'apply link stays on the board host' },
  },
  routeLabel: null,
  sources: [
    {
      provider: 'greenhouse',
      tenant: 'northwind',
      sourceJobId: '123',
      boardId: IDS.boardA,
      url: 'https://boards.greenhouse.io/northwind/jobs/123',
      lastSeenAt: '2026-12-06T08:00:00.000Z',
    },
  ],
  firstSeenAt: '2026-12-01T09:00:00.000Z',
  missingSince: null,
  expiredAt: null,
  mergedIntoJobId: null,
  application: null,
  autoEligibility: { eligible: false, blockers: ['No submit permission for this employer'] },
  ...overrides,
});

export const application = (overrides: Partial<Application> = {}): Application => ({
  id: IDS.app1,
  jobId: IDS.job1,
  job: job(),
  status: 'shortlisted',
  statusReason: null,
  bucket: null,
  mode: null,
  currentDraftId: null,
  runId: null,
  submittedAt: null,
  manualReportedAt: null,
  outcome: null,
  outcomeAt: null,
  outcomeNote: null,
  version: 1,
  createdAt: '2026-12-06T09:10:00.000Z',
  updatedAt: '2026-12-06T09:10:00.000Z',
  ...overrides,
});

export const autoPreview = (overrides: Partial<AutoRunPreview> = {}): AutoRunPreview => ({
  eligible: [],
  notEligible: [],
  providers: [],
  employers: [],
  cv: null,
  rules: {
    titles: [],
    locations: [],
    routeFilter: 'all',
    weights: { skills: 40, title: 25, location: 15, experience: 10, compensation: 10 },
  },
  answerPolicy: [],
  caps: { perRun: 5, perDay: 10, remainingToday: 10 },
  defaultExpiresAt: '2026-12-07T09:00:00.000Z',
  consent: { textVersion: 'v1', text: 'Consent text' },
  ...overrides,
});

export const counters = (overrides: Partial<Counters> = {}): Counters => ({
  search: { postingsFound: 14, uniqueMatches: 9, ready: 4, needsReview: 3, excluded: 2 },
  applications: { ready: 1, needsReview: 5, inProgress: 0, confirmedSubmitted: 6, manuallyReported: 7 },
  ...overrides,
});

/** The switch: off by default, nothing sent automatically in this deployment. */
export const autoApplyState = (overrides: Partial<AutoApplyState> = {}): AutoApplyState => ({
  enabled: false,
  enabledAt: null,
  consentReceiptId: null,
  consent: null,
  run: null,
  submissionsEnabled: true,
  ...overrides,
});

type RouteHandler = (request: RecordedRequest, match: RegExpMatchArray) => Response | Promise<Response>;

/** The data the fake server answers with; a test changes it before (or while) the screen runs. */
export interface ServerState {
  portals: Portal[];
  boards: SourceBoard[];
  preferences: Preferences;
  suggestedTitles: { title: string; reason: string }[];
  latestRun: SearchRun | null;
  runs: Map<string, SearchRun>;
  /** Result pages by cursor ('' = first page). */
  pages: Map<string, { items: SearchResult[]; nextCursor: string | null }>;
  counters: Counters;
  jobs: Map<string, JobDetail>;
  /** The Auto apply switch (`GET /v1/auto-apply`). */
  autoApply: AutoApplyState;
  /** `METHOD /path-regex` -> handler; checked before the built-in answers. */
  overrides: Map<string, RouteHandler>;
}

export interface Harness {
  api: FakeApi;
  state: ServerState;
  /** Replace the answer of one route, e.g. `on('POST /v1/applications', () => apiError(...))`. */
  on: (route: string, handler: RouteHandler) => void;
  /** Requests to one route, by method and path regex. */
  calls: (method: string, path: RegExp) => RecordedRequest[];
}

export function createServer(): Harness {
  const state: ServerState = {
    portals: fourPortals(),
    boards: [
      board(),
      board({
        id: IDS.boardB,
        provider: 'lever',
        companyName: 'Blue Harbor',
        postingCount: 7,
        coverage: {
          state: 'failed',
          lastSuccessAt: '2026-12-04T08:00:00.000Z',
          errorCode: 'provider_unavailable',
        },
      }),
    ],
    preferences: preferences(),
    suggestedTitles: [{ title: 'Software Engineer', reason: 'Your latest role' }],
    latestRun: null,
    runs: new Map(),
    pages: new Map(),
    counters: counters(),
    jobs: new Map(),
    autoApply: autoApplyState(),
    overrides: new Map(),
  };

  const builtIn: [string, RouteHandler][] = [
    ['GET /v1/portals', () => json(200, { portals: state.portals })],
    ['GET /v1/sources', () => json(200, { boards: state.boards })],
    ['GET /v1/preferences', () => json(200, { data: state.preferences, version: 3 })],
    ['GET /v1/profile/suggested-titles', () => json(200, { titles: state.suggestedTitles })],
    [
      'GET /v1/policy',
      () =>
        json(200, {
          env: 'test',
          submissionsEnabled: true,
          killSwitch: { global: false, providers: [] },
          providers: [
            { id: 'greenhouse', displayName: 'Greenhouse', tenants: [] },
            { id: 'lever', displayName: 'Lever', tenants: [] },
          ],
        }),
    ],
    ['GET /v1/searches/latest', () => json(200, { run: state.latestRun })],
    [
      'GET /v1/searches/([^/]+)/results',
      (request) => {
        const page = state.pages.get(request.url.searchParams.get('cursor') ?? '');
        return json(200, page ?? { items: [], nextCursor: null });
      },
    ],
    [
      'GET /v1/searches/([^/]+)',
      (_request, found) => {
        const run =
          state.runs.get(found[1] ?? '') ?? (state.latestRun?.id === found[1] ? state.latestRun : null);
        return run === null ? apiError(404, 'not_found', 'No such search.') : json(200, run);
      },
    ],
    ['GET /v1/counters', () => json(200, state.counters)],
    ['GET /v1/auto-apply', () => json(200, state.autoApply)],
    [
      'GET /v1/jobs/([^/]+)',
      (_request, found) => {
        const detail = state.jobs.get(found[1] ?? '');
        return detail === undefined ? apiError(404, 'not_found', 'No such job.') : json(200, detail);
      },
    ],
  ];

  const api = installFakeApi((request) => {
    const find = (entries: Iterable<[string, RouteHandler]>): Response | Promise<Response> | null => {
      for (const [route, handler] of entries) {
        const [method = '', pattern = ''] = route.split(' ');
        if (method !== request.method) continue;
        const found = request.url.pathname.match(new RegExp(`^${pattern}$`));
        if (found !== null) return handler(request, found);
      }
      return null;
    };
    return (
      find(state.overrides) ??
      find(builtIn) ??
      apiError(404, 'not_found', 'No such route in the test server.')
    );
  });

  return {
    api,
    state,
    on: (route, handler) => void state.overrides.set(route, handler),
    calls: (method, path) =>
      api.requests.filter((request) => request.method === method && path.test(request.url.pathname)),
  };
}

export interface Rendered extends RenderResult {
  shell: Shell;
  navigate: ReturnType<typeof vi.fn<Shell['navigate']>>;
}

export function renderScreen(overrides: Partial<Shell> = {}): Rendered {
  const navigate = vi.fn<Shell['navigate']>();
  const shell: Shell = { me, refreshMe: vi.fn(), screen: 'find-jobs', navigate, online: true, ...overrides };
  const view = render(
    <ShellContext value={shell}>
      <LiveRegion />
      <FindJobsScreen />
    </ShellContext>,
  );
  return { ...view, shell, navigate };
}

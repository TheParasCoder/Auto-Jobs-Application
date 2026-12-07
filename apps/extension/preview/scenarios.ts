// Dev-only: realistic answers for each preview state, served by a fake `fetch`. The shapes follow the
// contract types; the values are made up (no real person, employer or address).
import type {
  Application,
  AutoApplyState,
  Counters,
  HomeSummary,
  JobSummary,
  MatchResult,
  Me,
  Portal,
  Preferences,
  ProfileData,
  ProfileState,
  QuestionnaireStatus,
  Resume,
  SearchResult,
  SearchRun,
  SourceBoard,
} from '@jaa/contracts';
import { emptyProfile } from '../src/screens/review-cv/profile-data';

export const SCENARIOS = [
  'signed-out',
  'setup-cv',
  'setup-check',
  'setup-wishes',
  'home-setup',
  'jobs-locked',
  'home',
  'home-empty',
  'jobs',
  'applied',
  'history',
  'account',
  'menu',
] as const;
export type Scenario = (typeof SCENARIOS)[number];

export const isScenario = (value: unknown): value is Scenario =>
  typeof value === 'string' && (SCENARIOS as readonly string[]).includes(value);

const NOW = '2026-12-06T09:00:00.000Z';
const ID = {
  user: '5f0c1f0e-5d1c-4d5b-9d53-0d7f3c1f8a01',
  cv: '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11',
  revision: '3d6e3e88-9d3b-4d86-9a5d-9c9c8eac4f44',
  run: '7b0c3f3e-2c57-4d0c-9c61-3f6f1f6f0a01',
  boardA: '1d1b6c1e-7f0a-4b1e-8a55-2f1f0c2d3a01',
  boardB: '1d1b6c1e-7f0a-4b1e-8a55-2f1f0c2d3a02',
  job: (n: number): string => `3a2f9a51-0d55-4a0e-9d3b-6f0a7c1e5b0${n}`,
  app: (n: number): string => `9c4d2b7a-5e1f-4c3a-8b2d-1a0f9e8d7c0${n}`,
};

export const USER = { id: ID.user, email: 'asha.verma@example.com', displayName: 'Asha Verma' };

type Onboarding = Me['onboarding'];
const ONBOARDING: Record<'none' | 'cv' | 'profile' | 'done', Onboarding> = {
  none: {
    hasParsedCv: false,
    activeCvId: null,
    hasApprovedProfile: false,
    questionnaireComplete: false,
    complete: false,
  },
  cv: {
    hasParsedCv: true,
    activeCvId: ID.cv,
    hasApprovedProfile: false,
    questionnaireComplete: false,
    complete: false,
  },
  profile: {
    hasParsedCv: true,
    activeCvId: ID.cv,
    hasApprovedProfile: true,
    questionnaireComplete: false,
    complete: false,
  },
  done: {
    hasParsedCv: true,
    activeCvId: ID.cv,
    hasApprovedProfile: true,
    questionnaireComplete: true,
    complete: true,
  },
};

const field = <T>(value: T, confidence: number, snippet: string, confirmed = false) => ({
  value,
  confidence,
  evidence: [{ text: snippet, page: 1, line: 2, cvAssetId: ID.cv }],
  origin: 'extracted' as const,
  confirmed,
});

function profileData(): ProfileData {
  const data = emptyProfile();
  data.contact.fullName = field('Asha Verma', 0.97, 'ASHA VERMA', true);
  data.contact.email = field('asha.verma@example.com', 0.92, 'asha.verma@example.com | Dubai');
  data.headline = field('IT Support Engineer', 0.81, 'IT Support Engineer with 6 years');
  data.roles = [
    {
      id: 'role-1',
      origin: 'extracted',
      confirmed: false,
      confidence: 0.84,
      evidence: [
        {
          text: 'IT Support Engineer, Acme Gulf LLC, Mar 2019 - Present',
          page: 1,
          line: 12,
          cvAssetId: ID.cv,
        },
      ],
      title: 'IT Support Engineer',
      employer: 'Acme Gulf LLC',
      location: 'Dubai',
      start: '2019-03',
      end: 'present',
      description: null,
      skills: ['fortinet'],
    },
  ];
  data.skills = [
    {
      id: 'skill-1',
      origin: 'extracted',
      confirmed: true,
      confidence: 0.9,
      evidence: [],
      skillId: 'fortinet',
      label: 'Fortinet',
    },
  ];
  data.experience = {
    suggestedTotalMonths: 93,
    snapshotDate: '2026-11-30',
    intervals: [{ roleId: 'role-1', start: '2019-03', end: '2026-11' }],
    notCounted: [],
  };
  return data;
}

const resume = (active: boolean): Resume => ({
  id: ID.cv,
  versionNo: 1,
  filename: 'asha-verma-cv.pdf',
  type: 'pdf',
  sizeBytes: 182_000,
  status: 'parsed',
  statusReason: null,
  pageCount: 2,
  createdAt: NOW,
  parsedAt: NOW,
  isActive: active,
  actionable: { message: '', canFinishManually: false, canReplace: false },
});

function profileState(approved: boolean): ProfileState {
  const revision = {
    id: ID.revision,
    revisionNo: 1,
    status: approved ? ('approved' as const) : ('draft' as const),
    data: profileData(),
    version: 1,
    basedOnCvAssetId: ID.cv,
    approvedAt: approved ? NOW : null,
    createdAt: NOW,
    updatedAt: NOW,
  };
  return {
    draft: approved ? null : revision,
    approved: approved ? revision : null,
    activeCvId: ID.cv,
    pendingProposals: [],
  };
}

const preferences = (): Preferences => ({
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
});

const questionnaire = (complete: boolean): QuestionnaireStatus => ({
  complete,
  items: [
    { id: 'target_titles', required: true, satisfied: true, state: 'answered' },
    { id: 'target_locations', required: true, satisfied: true, state: 'answered' },
    {
      id: 'compensation_expected',
      required: true,
      satisfied: complete,
      state: complete ? 'answered' : 'missing',
    },
    { id: 'notice_period', required: true, satisfied: complete, state: complete ? 'answered' : 'missing' },
    {
      id: 'work_authorization:AE',
      required: true,
      satisfied: complete,
      state: complete ? 'answered' : 'missing',
    },
  ],
});

const portal = (id: string, name: string, homeUrl: string): Portal => ({
  id: id as Portal['id'],
  name,
  homeUrl,
  searchUrl: null,
  instructions: [
    'Sign in on the site yourself.',
    'Search for your job title.',
    'Copy the link of a job you like.',
  ],
  policyNote: 'Opened for you only. Nothing is read or sent on this site.',
  mode: 'handoff_only',
});

const PORTALS: Portal[] = [
  portal('linkedin', 'LinkedIn', 'https://www.linkedin.com/jobs/'),
  portal('indeed', 'Indeed', 'https://www.indeed.com/'),
  portal('naukri', 'Naukri', 'https://www.naukri.com/'),
  portal('naukrigulf', 'Naukrigulf', 'https://www.naukrigulf.com/'),
];

const BOARDS: SourceBoard[] = [
  {
    id: ID.boardA,
    provider: 'greenhouse',
    companyName: 'Northwind Labs',
    enabled: true,
    isFixture: false,
    postingCount: 42,
    coverage: { state: 'fresh', lastSuccessAt: NOW, errorCode: null },
  },
  {
    id: ID.boardB,
    provider: 'lever',
    companyName: 'Blue Harbor',
    enabled: true,
    isFixture: false,
    postingCount: 7,
    coverage: { state: 'fresh', lastSuccessAt: NOW, errorCode: null },
  },
];

const job = (n: number, title: string, company: string, overrides: Partial<JobSummary> = {}): JobSummary => ({
  id: ID.job(n),
  title,
  company,
  locationText: 'Dubai, UAE',
  city: 'Dubai',
  country: 'AE',
  workMode: 'hybrid',
  employmentType: 'full_time',
  compensation: { min: 14000, max: 18000, currency: 'AED', period: 'month' },
  route: {
    type: 'native',
    evidence: { source: 'source_metadata', detail: 'apply link stays on the board host' },
  },
  status: 'active',
  sourceKind: 'feed',
  publishedAt: '2026-12-03T09:00:00.000Z',
  lastSeenAt: NOW,
  ...overrides,
});

const signal = { known: true, score: 0.8, weight: 20, explanation: 'ok', matched: [], missing: [] };
const match = (score: number, overrides: Partial<MatchResult> = {}): MatchResult => ({
  relevant: true,
  score,
  coverage: 0.8,
  signals: { skills: signal, title: signal, location: signal, experience: signal, compensation: signal },
  classification: 'ready',
  reasons: ['Your title matches', '4 of 5 skills are on your CV'],
  missingRequirements: [],
  dealBreakers: [],
  autoEligible: false,
  autoBlockers: ['This employer has not allowed automatic sending'],
  ...overrides,
});

const RESULTS: SearchResult[] = [
  {
    job: job(1, 'IT Support Engineer', 'Northwind Labs'),
    match: match(91),
    application: null,
    probableDuplicateOf: null,
    sourceLabel: 'feed',
    aliasCount: 1,
  },
  {
    job: job(2, 'Network Support Specialist', 'Blue Harbor', { workMode: 'onsite', compensation: null }),
    match: match(78, { classification: 'needs_review', missingRequirements: ['CCNA certificate'] }),
    application: null,
    probableDuplicateOf: null,
    sourceLabel: 'feed',
    aliasCount: 1,
  },
  {
    job: job(3, 'Helpdesk Team Lead', 'Contoso Retail', { workMode: 'remote' }),
    match: match(72),
    application: null,
    probableDuplicateOf: null,
    sourceLabel: 'feed',
    aliasCount: 1,
  },
];

const RUN: SearchRun = {
  id: ID.run,
  status: 'completed',
  params: {
    routeFilter: 'all',
    boardIds: 'all',
    titles: ['IT Support Engineer'],
    titlesSource: 'explicit',
    locations: [{ city: 'Dubai', country: 'AE' }],
    preferences: preferences(),
  },
  counts: { postingsFound: 14, uniqueMatches: 9, ready: 4, needsReview: 3, excluded: 2 },
  coverage: [{ boardId: ID.boardA, state: 'fresh', lastSuccessAt: NOW, errorCode: null }],
  createdAt: NOW,
  startedAt: NOW,
  finishedAt: NOW,
  errorCode: null,
};

const application = (
  n: number,
  jobSummary: JobSummary,
  status: Application['status'],
  bucket: Application['bucket'],
): Application => ({
  id: ID.app(n),
  jobId: jobSummary.id,
  job: jobSummary,
  status,
  statusReason: null,
  bucket,
  mode: 'manual',
  currentDraftId: null,
  runId: null,
  submittedAt: status === 'submitted' ? NOW : null,
  manualReportedAt: status === 'submitted_manual' ? NOW : null,
  outcome: null,
  outcomeAt: null,
  outcomeNote: null,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
});

const APPLICATIONS: Application[] = [
  application(1, job(1, 'IT Support Engineer', 'Northwind Labs'), 'needs_review', 'needs_review'),
  application(2, job(4, 'Desktop Support Analyst', 'Fabrikam'), 'needs_review', 'needs_review'),
  application(3, job(5, 'Service Desk Engineer', 'Tailspin Air'), 'draft_ready', 'ready'),
  application(4, job(6, 'IT Technician', 'Wide World Importers'), 'submitted_manual', 'manually_reported'),
  application(5, job(7, 'Systems Administrator', 'Litware'), 'submitted', 'confirmed_submitted'),
];

const COUNTERS: Counters = {
  search: RUN.counts,
  applications: { ready: 1, needsReview: 2, inProgress: 0, confirmedSubmitted: 1, manuallyReported: 1 },
};
const EMPTY_COUNTERS: Counters = {
  search: null,
  applications: { ready: 0, needsReview: 0, inProgress: 0, confirmedSubmitted: 0, manuallyReported: 0 },
};

/** Auto apply off; nothing can be sent automatically in this deployment. */
export const AUTO_APPLY_OFF: AutoApplyState = {
  enabled: false,
  enabledAt: null,
  consentReceiptId: null,
  consent: null,
  run: null,
  submissionsEnabled: false,
};

const NO_OUTCOMES = { heard_back: 0, interview: 0, offer: 0, rejected: 0, no_reply: 0, withdrew: 0 };

/** What Home says for a base scenario (the lifecycle states add richer ones). */
function homeOf(scenario: Scenario, onboarding: Onboarding): HomeSummary {
  const action = (kind: HomeSummary['nextAction']['kind'], count = 0): HomeSummary['nextAction'] => ({
    kind,
    count,
    applicationId: null,
    searchRunId: null,
  });
  const base = {
    counters: COUNTERS,
    outcomes: { ...NO_OUTCOMES, heard_back: 1, interview: 1 },
    followUps: { items: [], total: 0 },
    autoApply: AUTO_APPLY_OFF,
  };
  const fresh = { ...base, counters: EMPTY_COUNTERS, outcomes: NO_OUTCOMES };
  if (!onboarding.hasParsedCv) return { ...fresh, journeyStep: 'upload_cv', nextAction: action('upload_cv') };
  if (!onboarding.hasApprovedProfile) {
    return { ...fresh, journeyStep: 'check_details', nextAction: action('check_details') };
  }
  if (!onboarding.questionnaireComplete) {
    return { ...fresh, journeyStep: 'job_wishes', nextAction: action('set_job_wishes') };
  }
  if (scenario === 'home-empty') {
    return {
      ...base,
      counters: EMPTY_COUNTERS,
      outcomes: NO_OUTCOMES,
      journeyStep: 'find_jobs',
      nextAction: action('start_search'),
    };
  }
  return { ...base, journeyStep: 'apply', nextAction: action('answer_questions', 2) };
}

export interface ScenarioSetup {
  signedIn: boolean;
  /** Remembered place (prefs.lastTab). */
  lastTab: string | null;
  onboarding: Onboarding;
}

export function setupOf(scenario: Scenario): ScenarioSetup {
  switch (scenario) {
    case 'signed-out':
      return { signedIn: false, lastTab: null, onboarding: ONBOARDING.none };
    case 'setup-cv':
      return { signedIn: true, lastTab: null, onboarding: ONBOARDING.none };
    case 'setup-check':
    case 'home-setup':
    case 'jobs-locked':
      return { signedIn: true, lastTab: null, onboarding: ONBOARDING.cv };
    case 'setup-wishes':
      return { signedIn: true, lastTab: null, onboarding: ONBOARDING.profile };
    case 'home':
    case 'home-empty':
    case 'account':
    case 'menu':
      return { signedIn: true, lastTab: 'home', onboarding: ONBOARDING.done };
    case 'jobs':
      return { signedIn: true, lastTab: 'find-jobs', onboarding: ONBOARDING.done };
    case 'applied':
      return { signedIn: true, lastTab: 'review-queue', onboarding: ONBOARDING.done };
    case 'history':
      return { signedIn: true, lastTab: 'history', onboarding: ONBOARDING.done };
  }
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const refused = (): Response =>
  json(409, {
    error: { code: 'preview_only', message: 'This is a preview. Nothing is saved.', requestId: 'preview' },
  });

/** The fake API for one scenario. */
export function fakeFetch(scenario: Scenario): typeof fetch {
  const { onboarding } = setupOf(scenario);
  const me: Me = {
    user: USER,
    onboarding,
    env: 'production',
    features: { submissionsEnabled: false, devAuth: false },
  };
  const routes: [string, RegExp, (url: URL) => Response][] = [
    [
      'GET',
      /^\/v1\/auth\/providers$/,
      () =>
        json(200, {
          providers: [{ id: 'google', displayName: 'Google', startPath: '/v1/auth/google/start' }],
        }),
    ],
    ['GET', /^\/v1\/me$/, () => json(200, me)],
    [
      'GET',
      /^\/v1\/policy$/,
      () =>
        json(200, {
          env: 'production',
          submissionsEnabled: false,
          killSwitch: { global: false, providers: [] },
          providers: [],
        }),
    ],
    ['GET', /^\/v1\/counters$/, () => json(200, scenario === 'home-empty' ? EMPTY_COUNTERS : COUNTERS)],
    ['GET', /^\/v1\/home$/, () => json(200, homeOf(scenario, onboarding))],
    ['GET', /^\/v1\/auto-apply$/, () => json(200, AUTO_APPLY_OFF)],
    [
      'GET',
      /^\/v1\/applications\/guided$/,
      () => {
        const ready = APPLICATIONS.filter((item) => item.status === 'draft_ready');
        return json(200, {
          items: ready.map((application) => ({
            application,
            handoff: null,
            handoffBlockedReason: null,
            score: 84,
            autoEligible: false,
          })),
          total: ready.length,
        });
      },
    ],
    [
      'GET',
      /^\/v1\/resumes$/,
      () => json(200, { items: onboarding.hasParsedCv ? [resume(onboarding.activeCvId !== null)] : [] }),
    ],
    [
      'GET',
      /^\/v1\/profile$/,
      () =>
        json(
          200,
          onboarding.hasParsedCv
            ? profileState(onboarding.hasApprovedProfile)
            : { draft: null, approved: null, activeCvId: null, pendingProposals: [] },
        ),
    ],
    ['GET', /^\/v1\/answers$/, () => json(200, { items: [] })],
    ['GET', /^\/v1\/questionnaire$/, () => json(200, questionnaire(onboarding.questionnaireComplete))],
    ['GET', /^\/v1\/preferences$/, () => json(200, { data: preferences(), version: 1 })],
    [
      'GET',
      /^\/v1\/profile\/suggested-titles$/,
      () => json(200, { titles: [{ title: 'IT Support Engineer', reason: 'Your latest job' }] }),
    ],
    ['GET', /^\/v1\/portals$/, () => json(200, { portals: PORTALS })],
    ['GET', /^\/v1\/sources$/, () => json(200, { boards: BOARDS })],
    ['GET', /^\/v1\/searches\/latest$/, () => json(200, { run: scenario === 'home-empty' ? null : RUN })],
    ['GET', /^\/v1\/searches\/[^/]+\/results$/, () => json(200, { items: RESULTS, nextCursor: null })],
    ['GET', /^\/v1\/searches\/[^/]+$/, () => json(200, RUN)],
    ['GET', /^\/v1\/auto-runs\/current$/, () => json(200, { run: null })],
    [
      'GET',
      /^\/v1\/applications$/,
      (url) => {
        const bucket = url.searchParams.get('bucket');
        const items = bucket === null ? APPLICATIONS : APPLICATIONS.filter((item) => item.bucket === bucket);
        return json(200, { items, nextCursor: null });
      },
    ],
  ];
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = init?.method ?? 'GET';
    await new Promise((resolve) => setTimeout(resolve, 60));
    for (const [routeMethod, pattern, reply] of routes) {
      if (routeMethod === method && pattern.test(url.pathname)) return reply(url);
    }
    if (method !== 'GET') return refused();
    return json(404, {
      error: { code: 'not_found', message: 'Not in the preview data.', requestId: 'preview' },
    });
  };
}

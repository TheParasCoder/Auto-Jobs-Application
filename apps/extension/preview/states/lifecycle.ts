// Dev-only preview states for the lifecycle: the Home journey with its one big button, outcome
// counters and "Follow up?", the Auto apply switch with its permission screen and live strip on
// Jobs, and outcome buttons on Applied. Made-up values: no real person, employer or address.
import type {
  Application,
  AutoApplyState,
  AutoRun,
  AutoRunPreview,
  FollowUp,
  HomeSummary,
  JobSummary,
} from '@jaa/contracts';

export const LIFECYCLE_STATES = [
  'home-guided',
  'home-follow-up',
  'home-renew',
  'home-waiting',
  'jobs-auto-consent',
  'jobs-auto-live',
  'jobs-auto-off-here',
  'applied-outcomes',
] as const;
export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

export const isLifecycleState = (value: unknown): value is LifecycleState =>
  typeof value === 'string' && (LIFECYCLE_STATES as readonly string[]).includes(value);

/** The base scenario of ../scenarios.ts and the remembered place of each state. */
export function lifecycleSetup(state: LifecycleState): {
  base: 'home' | 'jobs' | 'history';
  lastTab: string;
} {
  if (state.startsWith('home-')) return { base: 'home', lastTab: 'home' };
  if (state.startsWith('jobs-')) return { base: 'jobs', lastTab: 'find-jobs' };
  return { base: 'history', lastTab: 'history' };
}

/** What to click after the page loaded, for screenshots. Names match by substring. */
export const LIFECYCLE_SHOTS: readonly {
  state: LifecycleState;
  name?: string;
  dark?: boolean;
  full?: boolean;
  clicks: readonly { role: 'button' | 'tab' | 'switch'; name: string }[];
}[] = [
  { state: 'home-guided', clicks: [] },
  { state: 'home-guided', name: 'home-guided-full', full: true, clicks: [] },
  { state: 'home-guided', name: 'home-guided-dark', dark: true, clicks: [] },
  { state: 'home-follow-up', full: true, clicks: [] },
  { state: 'home-renew', clicks: [] },
  { state: 'home-waiting', clicks: [] },
  { state: 'jobs-auto-consent', clicks: [] },
  {
    state: 'jobs-auto-consent',
    name: 'jobs-auto-consent-screen',
    full: true,
    clicks: [{ role: 'switch', name: 'Auto apply' }],
  },
  { state: 'jobs-auto-live', clicks: [] },
  { state: 'jobs-auto-live', name: 'jobs-auto-live-full', full: true, clicks: [] },
  { state: 'jobs-auto-live', name: 'jobs-auto-live-dark', dark: true, clicks: [] },
  { state: 'jobs-auto-off-here', clicks: [] },
  { state: 'applied-outcomes', full: true, clicks: [] },
  { state: 'applied-outcomes', name: 'applied-outcomes-dark', dark: true, clicks: [] },
];

const NOW = '2026-12-06T09:00:00.000Z';
const CV = '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11';
const id = (kind: 'app' | 'job', n: number): string =>
  `${kind === 'app' ? '9c4d2b7a' : '3a2f9a51'}-5e1f-4c3a-8b2d-1a0f9e8d7d${String(n).padStart(2, '0')}`;

const job = (n: number, title: string, company: string): JobSummary => ({
  id: id('job', n),
  title,
  company,
  locationText: 'Dubai, UAE',
  city: 'Dubai',
  country: 'AE',
  workMode: 'hybrid',
  employmentType: 'full_time',
  compensation: null,
  route: { type: 'external', evidence: { source: 'source_metadata', detail: 'apply link on the listing' } },
  status: 'active',
  sourceKind: 'feed',
  publishedAt: '2026-11-03T09:00:00.000Z',
  lastSeenAt: NOW,
});

const application = (
  n: number,
  summary: JobSummary,
  status: Application['status'],
  extra: Partial<Application> = {},
): Application => ({
  id: id('app', n),
  jobId: summary.id,
  job: summary,
  status,
  statusReason: null,
  bucket:
    status === 'submitted'
      ? 'confirmed_submitted'
      : status === 'submitted_manual'
        ? 'manually_reported'
        : status === 'draft_ready'
          ? 'ready'
          : null,
  mode: status === 'submitted' ? 'auto' : 'manual',
  currentDraftId: null,
  runId: null,
  submittedAt: status === 'submitted' ? '2026-11-18T10:00:00.000Z' : null,
  manualReportedAt: status === 'submitted_manual' ? '2026-11-20T15:30:00.000Z' : null,
  outcome: null,
  outcomeAt: null,
  outcomeNote: null,
  version: 2,
  createdAt: '2026-11-10T09:00:00.000Z',
  updatedAt: '2026-11-20T15:30:00.000Z',
  ...extra,
});

const FOLLOW_UPS: FollowUp[] = [
  {
    applicationId: id('app', 1),
    job: job(1, 'IT Technician', 'Wide World Importers'),
    status: 'submitted_manual',
    sentAt: '2026-11-20T15:30:00.000Z',
    daysSince: 16,
  },
  {
    applicationId: id('app', 2),
    job: job(2, 'Systems Administrator', 'Adventure Works'),
    status: 'submitted',
    sentAt: '2026-11-18T10:00:00.000Z',
    daysSince: 18,
  },
];

const CONSENT = {
  valid: true,
  reason: null,
  expiresAt: '2026-12-13T09:00:00.000Z',
  cvAssetId: CV,
  perRunCap: 5,
  perDayCap: 10,
};

function autoApply(state: LifecycleState): AutoApplyState {
  if (state === 'jobs-auto-live') {
    return {
      enabled: true,
      enabledAt: '2026-12-05T09:00:00.000Z',
      consentReceiptId: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e60',
      consent: CONSENT,
      run: null,
      submissionsEnabled: true,
    };
  }
  if (state === 'jobs-auto-off-here') {
    return {
      enabled: true,
      enabledAt: '2026-12-05T09:00:00.000Z',
      consentReceiptId: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e60',
      consent: CONSENT,
      run: null,
      submissionsEnabled: false,
    };
  }
  if (state === 'home-renew') {
    return {
      enabled: true,
      enabledAt: '2026-11-25T09:00:00.000Z',
      consentReceiptId: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e60',
      consent: { ...CONSENT, valid: false, reason: 'consent_expired' },
      run: null,
      submissionsEnabled: true,
    };
  }
  return {
    enabled: false,
    enabledAt: null,
    consentReceiptId: null,
    consent: null,
    run: null,
    submissionsEnabled: false,
  };
}

function home(state: LifecycleState): HomeSummary {
  const action = (kind: HomeSummary['nextAction']['kind'], count = 0): HomeSummary['nextAction'] => ({
    kind,
    count,
    applicationId: null,
    searchRunId: null,
  });
  const base: Omit<HomeSummary, 'journeyStep' | 'nextAction'> = {
    counters: {
      search: { postingsFound: 31, uniqueMatches: 18, ready: 9, needsReview: 4, excluded: 5 },
      applications: { ready: 8, needsReview: 0, inProgress: 0, confirmedSubmitted: 4, manuallyReported: 7 },
    },
    outcomes: { heard_back: 2, interview: 3, offer: 1, rejected: 2, no_reply: 1, withdrew: 0 },
    followUps: { items: FOLLOW_UPS, total: 4 },
    autoApply: autoApply(state),
  };
  switch (state) {
    case 'home-follow-up':
      return { ...base, journeyStep: 'outcome', nextAction: action('record_outcome', 4) };
    case 'home-renew':
      return {
        ...base,
        followUps: { items: [], total: 0 },
        journeyStep: 'find_jobs',
        nextAction: action('renew_auto_apply'),
      };
    case 'home-waiting':
      return {
        ...base,
        followUps: { items: [], total: 0 },
        journeyStep: 'apply',
        nextAction: action('wait_for_drafts', 6),
      };
    case 'home-guided':
    case 'jobs-auto-consent':
    case 'jobs-auto-live':
    case 'jobs-auto-off-here':
    case 'applied-outcomes':
      return { ...base, journeyStep: 'apply', nextAction: action('submit_guided', 8) };
  }
}

const PREPARING: Application[] = [3, 4, 5, 6, 7, 8].map((n) =>
  application(n, job(n, 'IT Support Engineer', `Employer ${n}`), 'shortlisted', {
    createdAt: '2026-12-06T09:00:30.000Z',
  }),
);

const RUN: AutoRun = {
  id: '7b0c3f3e-2c57-4d0c-9c61-3f6f1f6f0a09',
  status: 'active',
  caps: { perRun: 5, perDay: 10 },
  sentCount: 1,
  expiresAt: '2026-12-07T09:00:00.000Z',
  items: [
    {
      applicationId: id('app', 20),
      job: job(20, 'Network Engineer', 'Contoso'),
      state: 'done',
      applicationStatus: 'submitted',
      inFlight: false,
    },
    {
      applicationId: id('app', 21),
      job: job(21, 'IT Support Engineer', 'Acme Networks'),
      state: 'in_flight',
      applicationStatus: 'submitting',
      inFlight: true,
    },
    {
      applicationId: id('app', 22),
      job: job(22, 'Helpdesk Lead', 'Fabrikam'),
      state: 'pending',
      applicationStatus: 'queued',
      inFlight: false,
    },
  ],
  counts: { total: 3, pending: 1, inFlight: 1, done: 1, review: 0, cancelled: 0, failed: 0 },
  createdAt: NOW,
  pausedAt: null,
  stoppedAt: null,
  completedAt: null,
};

const READY: Application[] = Array.from({ length: 8 }, (_, index) =>
  application(
    30 + index,
    job(30 + index, 'Service Desk Engineer', `Ready Employer ${index + 1}`),
    'draft_ready',
  ),
);

const PREVIEW: AutoRunPreview = {
  eligible: [],
  notEligible: [],
  providers: ['Greenhouse'],
  employers: [],
  cv: { resumeId: CV, filename: 'asha-verma-cv.pdf', versionNo: 1 },
  rules: {
    titles: ['IT Support Engineer'],
    locations: [{ city: 'Dubai', country: 'AE' }],
    routeFilter: 'all',
    weights: { skills: 40, title: 25, location: 15, experience: 10, compensation: 10 },
  },
  answerPolicy: ['Personal questions are never answered for you.'],
  caps: { perRun: 5, perDay: 10, remainingToday: 10 },
  defaultExpiresAt: '2026-12-13T09:00:00.000Z',
  consent: {
    textVersion: 'auto-apply-v1',
    text: 'I allow Auto apply to send my CV and my checked answers to employers that allow it, within my limits.',
  },
};

const DONE: Application[] = [
  application(40, job(40, 'IT Technician', 'Wide World Importers'), 'submitted_manual', {
    outcome: 'interview',
    outcomeAt: '2026-12-04T09:00:00.000Z',
    outcomeNote: 'Second round on Monday at 10.',
  }),
  application(41, job(41, 'Systems Administrator', 'Adventure Works'), 'submitted'),
  application(42, job(42, 'Desktop Support Analyst', 'Proseware'), 'submitted_manual', {
    outcome: 'rejected',
    outcomeAt: '2026-12-02T09:00:00.000Z',
  }),
  application(43, job(43, 'IT Coordinator', 'Litware'), 'shortlisted', {
    createdAt: '2026-12-06T08:00:00.000Z',
  }),
];

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** The answer for one request in a lifecycle state, or null to use the base preview routes. */
export function lifecycleReply(state: LifecycleState, method: string, url: URL): Response | null {
  const path = url.pathname;
  if (method === 'GET' && path === '/v1/home') return json(200, home(state));
  if (method === 'GET' && path === '/v1/auto-apply') {
    // The outcomes view shows "Preparing" for the job the switch saved.
    return json(
      200,
      state === 'applied-outcomes'
        ? { ...autoApply('jobs-auto-live'), enabledAt: '2026-12-05T09:00:00.000Z' }
        : autoApply(state),
    );
  }
  if (method === 'POST' && path === '/v1/auto-runs/preview') return json(200, PREVIEW);
  if (state.startsWith('jobs-auto')) {
    if (method === 'GET' && path === '/v1/applications' && url.searchParams.get('status') === 'shortlisted') {
      return json(200, { items: state === 'jobs-auto-live' ? PREPARING : [], nextCursor: null });
    }
    if (method === 'GET' && path === '/v1/auto-runs/current') {
      return json(200, { run: state === 'jobs-auto-live' ? RUN : null });
    }
    if (method === 'GET' && path === '/v1/applications/guided') {
      return json(200, {
        items: READY.map((item) => ({
          application: item,
          handoff: null,
          handoffBlockedReason: null,
          score: 80,
          autoEligible: false,
        })),
        total: READY.length,
      });
    }
  }
  if (state === 'applied-outcomes' && method === 'GET' && path === '/v1/applications') {
    return json(200, { items: DONE, nextCursor: null });
  }
  return null;
}

/** Wraps the base preview fetch: lifecycle routes first, the rest from the base. */
export function withLifecycleState(state: LifecycleState, base: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const reply = lifecycleReply(state, init?.method ?? 'GET', url);
    if (reply === null) return base(input, init);
    await new Promise((resolve) => setTimeout(resolve, 60));
    return reply;
  };
}

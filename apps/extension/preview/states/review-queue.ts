// Dev-only preview states for the Applied tab (To do, Sending, Done, the application checklist and
// "Apply to all ready"). Made-up values: no real person, employer or address.
//
// Wiring (owner of preview/scenarios.ts): add QUEUE_STATES to SCENARIOS, map each through
// `queueSetup(state)` in `setupOf`, and try `queueReply(state, method, url)` before the routes of
// `fakeFetch` (a null answer falls through to the base routes). QUEUE_SHOTS lists the clicks for
// scripts/screenshot.ts.
import type {
  Application,
  AutoRun,
  AutoRunPreview,
  ApplicationDetail,
  ApplicationDraft,
  Counters,
  FormQuestion,
  JobDetail,
  JobSummary,
  ProfileKit,
  ResolvedAnswer,
} from '@jaa/contracts';

export const QUEUE_STATES = [
  'applied-todo',
  'applied-detail',
  'applied-ready',
  'applied-one-by-one',
  'applied-sending',
  'applied-done',
  'applied-auto',
  'applied-run',
  'applied-empty',
] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

export const isQueueState = (value: unknown): value is QueueState =>
  typeof value === 'string' && (QUEUE_STATES as readonly string[]).includes(value);

/** The remembered place of each state (prefs.lastTab). */
export function queueSetup(state: QueueState): { lastTab: 'review-queue' | 'history' } {
  return { lastTab: state === 'applied-done' ? 'history' : 'review-queue' };
}

/** What to click after the page loaded, for screenshots. Names match by substring. */
export const QUEUE_SHOTS: readonly {
  state: QueueState;
  name?: string;
  dark?: boolean;
  full?: boolean;
  clicks: readonly { role: 'button' | 'tab'; name: string }[];
}[] = [
  { state: 'applied-todo', clicks: [] },
  { state: 'applied-todo', name: 'applied-todo-full', full: true, clicks: [] },
  { state: 'applied-todo', name: 'applied-todo-dark', dark: true, clicks: [] },
  {
    state: 'applied-detail',
    full: true,
    clicks: [{ role: 'button', name: 'Answer 2 questions' }],
  },
  {
    state: 'applied-ready',
    full: true,
    clicks: [{ role: 'button', name: 'Apply now: Service Desk Engineer' }],
  },
  {
    state: 'applied-one-by-one',
    full: true,
    clicks: [
      { role: 'button', name: 'Apply to all ready' },
      { role: 'button', name: 'Open application page' },
    ],
  },
  { state: 'applied-sending', clicks: [{ role: 'tab', name: 'Sending' }] },
  { state: 'applied-done', full: true, clicks: [{ role: 'tab', name: 'Done' }] },
  { state: 'applied-done', name: 'applied-done-dark', dark: true, clicks: [{ role: 'tab', name: 'Done' }] },
  { state: 'applied-auto', clicks: [] },
  {
    state: 'applied-auto',
    name: 'applied-auto-review',
    full: true,
    clicks: [{ role: 'button', name: 'Check and send' }],
  },
  { state: 'applied-run', full: true, clicks: [{ role: 'button', name: 'See progress' }] },
  { state: 'applied-empty', clicks: [] },
];

const NOW = '2026-12-06T09:00:00.000Z';
const CV = '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11';
const id = (kind: 'app' | 'job' | 'draft', n: number): string =>
  `${kind === 'app' ? '9c4d2b7a' : kind === 'job' ? '3a2f9a51' : '2e3f4a5b'}-5e1f-4c3a-8b2d-1a0f9e8d7c${String(n).padStart(2, '0')}`;

const job = (n: number, title: string, company: string, overrides: Partial<JobSummary> = {}): JobSummary => ({
  id: id('job', n),
  title,
  company,
  locationText: 'Dubai, UAE',
  city: 'Dubai',
  country: 'AE',
  workMode: 'hybrid',
  employmentType: 'full_time',
  compensation: { min: 14000, max: 18000, currency: 'AED', period: 'month' },
  route: { type: 'external', evidence: { source: 'source_metadata', detail: 'apply link on the listing' } },
  status: 'active',
  sourceKind: 'feed',
  publishedAt: '2026-12-03T09:00:00.000Z',
  lastSeenAt: NOW,
  ...overrides,
});

const application = (
  n: number,
  summary: JobSummary,
  status: Application['status'],
  bucket: Application['bucket'],
  at = NOW,
): Application => ({
  id: id('app', n),
  jobId: summary.id,
  job: summary,
  status,
  statusReason: null,
  bucket,
  mode: 'manual',
  currentDraftId: status === 'shortlisted' ? null : id('draft', n),
  runId: null,
  submittedAt: status === 'submitted' ? at : null,
  manualReportedAt: status === 'submitted_manual' ? at : null,
  outcome: null,
  outcomeAt: null,
  outcomeNote: null,
  version: 1,
  createdAt: at,
  updatedAt: at,
});

const READY = [
  application(1, job(1, 'Service Desk Engineer', 'Tailspin Air'), 'draft_ready', 'ready'),
  application(
    2,
    job(2, 'IT Support Specialist', 'Contoso Retail', { workMode: 'onsite' }),
    'draft_ready',
    'ready',
  ),
  application(
    3,
    job(3, 'Desktop Support Analyst', 'Fabrikam', { compensation: null, workMode: 'remote' }),
    'draft_ready',
    'ready',
  ),
];
const WAITING = [
  application(4, job(4, 'IT Support Engineer', 'Northwind Labs'), 'needs_review', 'needs_review'),
  application(5, job(5, 'Network Support Specialist', 'Blue Harbor'), 'unknown_outcome', 'needs_review'),
];
const SAVED = [application(6, job(6, 'Helpdesk Team Lead', 'Litware'), 'shortlisted', null)];
const DONE = [
  application(
    7,
    job(7, 'IT Technician', 'Wide World Importers'),
    'submitted_manual',
    'manually_reported',
    '2026-12-05T11:20:00.000Z',
  ),
  application(
    8,
    job(8, 'Systems Administrator', 'Adventure Works'),
    'submitted',
    'confirmed_submitted',
    '2026-12-04T15:05:00.000Z',
  ),
  application(9, job(9, 'IT Coordinator', 'Proseware'), 'skipped', null, '2026-12-02T08:00:00.000Z'),
];
const ALL = [...READY, ...WAITING, ...SAVED, ...DONE];

const QUESTIONS: FormQuestion[] = [
  { id: 'q_name', label: 'Full name', required: true, type: 'text', sensitivity: 'none' },
  { id: 'q_email', label: 'Email', required: true, type: 'text', sensitivity: 'none' },
  { id: 'q_phone', label: 'Phone number', required: true, type: 'text', sensitivity: 'none' },
  {
    id: 'q_notice',
    label: 'Notice period',
    required: true,
    type: 'single_select',
    options: [
      { value: 'immediate', label: 'Immediately' },
      { value: '30', label: '30 days' },
      { value: '60', label: '60 days' },
    ],
    sensitivity: 'none',
  },
  {
    id: 'q_salary',
    label: 'Expected monthly salary',
    required: true,
    type: 'number',
    sensitivity: 'none',
    unit: { kind: 'expected', currency: 'AED', period: 'month', basis: 'gross' },
  },
  {
    id: 'q_auth',
    label: 'Can you work in the UAE without a visa sponsor?',
    required: true,
    type: 'boolean',
    sensitivity: 'work_authorization_attestation',
  },
];

const resolved = (questionId: string, value: string | number, display: string): ResolvedAnswer => ({
  questionId,
  status: 'resolved',
  value,
  display,
  source:
    questionId === 'q_notice'
      ? { answerId: 'b1f0c3a2-1d4e-4f5a-9b6c-7d8e9f0a1b2c' }
      : { profileField: 'contact' },
  evidence:
    questionId === 'q_name'
      ? [{ text: 'ASHA VERMA, IT Support Engineer', page: 1, line: 1, cvAssetId: CV }]
      : [],
  conversion: null,
});

function draftFor(n: number, waiting: boolean): ApplicationDraft {
  const answers: ResolvedAnswer[] = [
    resolved('q_name', 'Asha Verma', 'Asha Verma'),
    resolved('q_email', 'asha.verma@example.com', 'asha.verma@example.com'),
    resolved('q_phone', '+971 50 000 0000', '+971 50 000 0000'),
    resolved('q_notice', '30', '30 days'),
    waiting
      ? {
          questionId: 'q_salary',
          status: 'needs_review',
          reason: 'basis_unspecified',
          detail: '',
          suggestion: '16000',
        }
      : resolved('q_salary', 16000, 'AED 16,000 per month'),
    waiting
      ? {
          questionId: 'q_auth',
          status: 'needs_review',
          reason: 'sensitive_confirmation_required',
          detail: '',
          suggestion: null,
        }
      : resolved('q_auth', 'yes', 'Yes'),
  ];
  return {
    id: id('draft', n),
    version: 1,
    status: waiting ? 'needs_review' : 'ready',
    fieldsSource: 'provider_form',
    expectedFields: QUESTIONS,
    cv: { resumeId: CV, filename: 'asha-verma-cv.pdf', versionNo: 1 },
    profileRevisionId: null,
    answers,
    confirmations: [],
    consentChecklist: [
      { id: 'cv_selected', label: 'A CV is chosen', required: true, satisfied: true },
      { id: 'answers_confirmed', label: 'All questions are answered', required: true, satisfied: !waiting },
    ],
    postingRevision: 'rev-1',
    formRevision: 'rev-1',
    createdAt: NOW,
  };
}

function detailOf(item: Application): ApplicationDetail {
  const n = Number(item.id.slice(-2));
  return {
    ...item,
    draft: item.status === 'shortlisted' ? null : draftFor(n, item.status === 'needs_review'),
    autoEligibility: { eligible: false, blockers: ['This employer does not allow automatic sending.'] },
    inFlight: false,
    receipt:
      item.status === 'submitted'
        ? {
            id: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f',
            applicationId: item.id,
            provider: 'greenhouse',
            tenant: 'adventureworks',
            providerReceiptId: 'AW-2026-04412',
            acceptedAt: item.submittedAt ?? NOW,
            reconciled: false,
            summary: {
              sourceJobId: '42',
              formRevision: 'rev-1',
              questionIds: ['q_name'],
              cvAssetId: CV,
              cvSha256: null,
              provider: {},
            },
          }
        : null,
  };
}

const host = (summary: JobSummary): string =>
  `careers.${summary.company.toLowerCase().replaceAll(/[^a-z]+/g, '')}.example`;

function jobDetailOf(summary: JobSummary): JobDetail {
  return {
    ...summary,
    descriptionText: 'Support our people and systems.',
    originalUrl: `https://${host(summary)}/jobs/${summary.id.slice(-2)}`,
    applyUrl: `https://${host(summary)}/jobs/${summary.id.slice(-2)}/apply`,
    requisitionId: null,
    sourceRoute: summary.route,
    routeLabel: null,
    sources: [],
    firstSeenAt: NOW,
    missingSince: null,
    expiredAt: null,
    mergedIntoJobId: null,
    application: null,
    autoEligibility: { eligible: false, blockers: [] },
  };
}

const KIT: ProfileKit = {
  headline: 'IT Support Engineer',
  summary: 'Six years of IT support in busy offices.',
  contact: {
    fullName: 'Asha Verma',
    email: 'asha.verma@example.com',
    phone: '+971 50 000 0000',
    location: 'Dubai',
    links: [],
  },
  skills: [{ skillId: 'fortinet', label: 'Fortinet' }],
  experience: [],
  education: [],
  certifications: [],
  languages: [{ name: 'English', proficiency: 'Fluent' }],
  answers: [{ label: 'Notice period', display: '30 days', answerId: 'b1f0c3a2-1d4e-4f5a-9b6c-7d8e9f0a1b2c' }],
  cv: { resumeId: CV, filename: 'asha-verma-cv.pdf' },
};

const AUTO_PREVIEW: AutoRunPreview = {
  eligible: READY.slice(0, 2).map((item) => ({
    applicationId: item.id,
    job: item.job,
    provider: 'greenhouse',
    tenant: item.job.company.toLowerCase().replaceAll(' ', ''),
    employer: item.job.company,
  })),
  notEligible: [
    {
      applicationId: READY[2]!.id,
      job: READY[2]!.job,
      blockers: ['This employer does not allow automatic sending.'],
    },
  ],
  providers: ['Greenhouse'],
  employers: READY.slice(0, 2).map((item) => item.job.company),
  cv: { resumeId: CV, filename: 'asha-verma-cv.pdf', versionNo: 1 },
  rules: {
    titles: ['IT Support Engineer'],
    locations: [{ city: 'Dubai', country: 'AE' }],
    routeFilter: 'all',
    weights: { skills: 35, title: 25, location: 15, experience: 15, compensation: 10 },
  },
  answerPolicy: ['Personal questions are never answered for you.'],
  caps: { perRun: 5, perDay: 10, remainingToday: 10 },
  defaultExpiresAt: '2026-12-07T09:00:00.000Z',
  consent: {
    textVersion: 'auto-run-v1',
    text: 'I allow the jobs listed above to be sent for me, with my CV and my checked answers.',
  },
};

const RUN: AutoRun = {
  id: '7b0c3f3e-2c57-4d0c-9c61-3f6f1f6f0a09',
  status: 'active',
  caps: { perRun: 5, perDay: 10 },
  sentCount: 1,
  expiresAt: '2026-12-07T09:00:00.000Z',
  items: [
    {
      applicationId: READY[0]!.id,
      job: READY[0]!.job,
      state: 'done',
      applicationStatus: 'submitted',
      inFlight: false,
    },
    {
      applicationId: READY[1]!.id,
      job: READY[1]!.job,
      state: 'in_flight',
      applicationStatus: 'submitting',
      inFlight: true,
    },
    {
      applicationId: READY[2]!.id,
      job: READY[2]!.job,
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

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function itemsFor(state: QueueState, url: URL): Application[] {
  if (state === 'applied-empty') return [];
  const bucket = url.searchParams.get('bucket');
  const status = url.searchParams.get('status');
  if (bucket !== null) return ALL.filter((item) => item.bucket === bucket);
  if (status !== null) return ALL.filter((item) => item.status === status);
  return [...DONE, ...WAITING, ...READY];
}

const sendingOn = (state: QueueState): boolean => state === 'applied-auto' || state === 'applied-run';

/** The answer for one request in a queue state, or null to use the base preview routes. */
export function queueReply(state: QueueState, method: string, url: URL): Response | null {
  const path = url.pathname;
  const counters: Counters = {
    search: null,
    applications:
      state === 'applied-empty'
        ? { ready: 0, needsReview: 0, inProgress: 0, confirmedSubmitted: 0, manuallyReported: 0 }
        : { ready: 3, needsReview: 2, inProgress: 0, confirmedSubmitted: 1, manuallyReported: 1 },
  };
  if (method === 'GET' && path === '/v1/counters') return json(200, counters);
  if (method === 'GET' && path === '/v1/applications') {
    return json(200, { items: itemsFor(state, url), nextCursor: null });
  }
  if (method === 'GET' && path === '/v1/auto-runs/current') {
    return json(200, { run: state === 'applied-run' ? RUN : null });
  }
  if (method === 'POST' && path === '/v1/auto-runs/preview') return json(200, AUTO_PREVIEW);
  if (method === 'GET' && path === `/v1/auto-runs/${RUN.id}`) return json(200, RUN);
  if (method === 'GET' && path === `/v1/auto-runs/${RUN.id}/events`) {
    return json(200, {
      items: [
        {
          seq: 1,
          runId: RUN.id,
          applicationId: null,
          type: 'run_started',
          fromStatus: null,
          toStatus: null,
          detail: {},
          at: NOW,
        },
      ],
      nextAfter: 1,
    });
  }
  if (method === 'GET' && path === '/v1/profile/kit') return json(200, KIT);
  if (method === 'GET' && path === '/v1/applications/guided') {
    const items = state === 'applied-empty' ? [] : READY;
    return json(200, {
      items: items.map((application, index) => ({
        application,
        handoff: null,
        handoffBlockedReason: null,
        score: 88 - index * 6,
        autoEligible: false,
      })),
      total: items.length,
    });
  }
  if (sendingOn(state) && method === 'GET' && path === '/v1/policy') {
    return json(200, {
      env: 'production',
      submissionsEnabled: true,
      killSwitch: { global: false, providers: [] },
      providers: [],
    });
  }
  const one = /^\/v1\/applications\/([^/]+)(\/[a-z-]+)?$/.exec(path);
  if (one !== null) {
    const item = ALL.find((candidate) => candidate.id === one[1]);
    if (item === undefined) return null;
    const action = one[2] ?? '';
    if (method === 'GET' && action === '') return json(200, detailOf(item));
    if (method === 'GET' && action === '/events') {
      return json(200, {
        items: [
          {
            seq: 1,
            runId: null,
            applicationId: item.id,
            type: 'draft_prepared',
            fromStatus: null,
            toStatus: 'draft_ready',
            detail: {},
            at: '2026-12-01T10:00:00.000Z',
          },
          {
            seq: 2,
            runId: null,
            applicationId: item.id,
            type: item.status === 'submitted' ? 'attempt_accepted' : 'manual_reported',
            fromStatus: 'draft_ready',
            toStatus: item.status,
            detail: {},
            at: item.updatedAt,
          },
        ],
        nextAfter: 2,
      });
    }
    if (method === 'GET' && action === '/receipt') {
      const receipt = detailOf(item).receipt;
      return receipt === null ? null : json(200, receipt);
    }
    if (method === 'POST' && action === '/handoff') {
      const target = host(item.job);
      return json(200, {
        url: `https://${target}/jobs/${item.job.id.slice(-2)}/apply`,
        hostname: target,
        idn: false,
        routeType: item.job.route.type,
        portal: null,
      });
    }
    if (method === 'POST' && action === '/manual-report') {
      return json(200, {
        ...item,
        status: 'submitted_manual',
        bucket: 'manually_reported',
        manualReportedAt: NOW,
      });
    }
    return null;
  }
  const jobMatch = /^\/v1\/jobs\/([^/]+)$/.exec(path);
  if (method === 'GET' && jobMatch !== null) {
    const item = ALL.find((candidate) => candidate.job.id === jobMatch[1]);
    return item === undefined ? null : json(200, jobDetailOf(item.job));
  }
  return null;
}

/** Wraps the base preview fetch: queue routes first, the rest from the base. */
export function withQueueStates(state: QueueState, base: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (sendingOn(state) && url.pathname === '/v1/me') {
      // Sending switched on, to show the "Send automatically" card instead of the info card.
      const me = (await (await base(input, init)).json()) as { features: object };
      return json(200, { ...me, features: { ...me.features, submissionsEnabled: true } });
    }
    const reply = queueReply(state, init?.method ?? 'GET', url);
    if (reply === null) return base(input, init);
    await new Promise((resolve) => setTimeout(resolve, 60));
    return reply;
  };
}

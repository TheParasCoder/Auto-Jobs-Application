// Test helpers for the Review Queue and History screens: a signed-in shell around a screen, a small
// router over the fake API, and builders for the DTOs these screens show.
import { render, type RenderResult } from '@testing-library/react';
import type { ReactNode } from 'react';
import type {
  Application,
  ApplicationDetail,
  ApplicationDraft,
  ApplicationEvent,
  AutoRun,
  AutoRunPreview,
  FormQuestion,
  JobDetail,
  JobSummary,
  Me,
  ProfileKit,
  Receipt,
  Resume,
  RunEvent,
} from '@jaa/contracts';
import { vi } from 'vitest';
import { installChromeMock, type ChromeMock } from '../../../../test/chrome-mock';
import {
  apiError,
  installFakeApi,
  json,
  tokens,
  type FakeApi,
  type RecordedRequest,
} from '../../../../test/fake-api';
import { writeSession } from '../../../lib/session-store';
import { ShellContext, type ScreenId, type Shell } from '../../../state/shell';

export const IDS = {
  app1: '7b0d2c1e-3f4a-4b5c-8d6e-0a1b2c3d4e01',
  app2: '7b0d2c1e-3f4a-4b5c-8d6e-0a1b2c3d4e02',
  app3: '7b0d2c1e-3f4a-4b5c-8d6e-0a1b2c3d4e03',
  job1: '1c9e8d7f-6a5b-4c3d-9e2f-1a0b9c8d7e01',
  job2: '1c9e8d7f-6a5b-4c3d-9e2f-1a0b9c8d7e02',
  job3: '1c9e8d7f-6a5b-4c3d-9e2f-1a0b9c8d7e03',
  cv1: '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b01',
  cv2: '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b02',
  run1: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c01',
  draft1: '2e3f4a5b-6c7d-4e8f-9a0b-1c2d3e4f5a01',
  answer1: '3f4a5b6c-7d8e-4f9a-8b0c-2d3e4f5a6b01',
  receipt1: '4a5b6c7d-8e9f-4a0b-9c1d-3e4f5a6b7c01',
} as const;

const AT = '2026-12-01T09:30:00.000Z';

export function makeMe(overrides: Partial<Me> = {}): Me {
  return {
    user: tokens('x').user,
    onboarding: {
      hasParsedCv: true,
      activeCvId: IDS.cv1,
      hasApprovedProfile: true,
      questionnaireComplete: true,
      complete: true,
    },
    env: 'test',
    features: { submissionsEnabled: true, devAuth: true },
    ...overrides,
  };
}

export function makeJob(overrides: Partial<JobSummary> = {}): JobSummary {
  return {
    id: IDS.job1,
    title: 'Backend Engineer',
    company: 'Northwind Labs',
    locationText: 'Dubai, United Arab Emirates',
    city: 'Dubai',
    country: 'AE',
    workMode: 'hybrid',
    employmentType: 'full_time',
    compensation: { min: 18000, max: 22000, currency: 'AED', period: 'month' },
    route: {
      type: 'native',
      evidence: { source: 'integration_verified', detail: 'Verified apply endpoint' },
    },
    status: 'active',
    sourceKind: 'feed',
    publishedAt: AT,
    lastSeenAt: AT,
    ...overrides,
  };
}

export function makeJobDetail(overrides: Partial<JobDetail> = {}): JobDetail {
  const job = makeJob(overrides);
  return {
    ...job,
    descriptionText: 'Build and run backend services.',
    originalUrl: 'https://jobs.northwind.example/postings/42',
    applyUrl: 'https://jobs.northwind.example/postings/42/apply',
    requisitionId: null,
    sourceRoute: job.route,
    routeLabel: null,
    sources: [],
    firstSeenAt: AT,
    missingSince: null,
    expiredAt: null,
    mergedIntoJobId: null,
    application: null,
    autoEligibility: { eligible: true, blockers: [] },
    ...overrides,
  };
}

export function makeApplication(overrides: Partial<Application> = {}): Application {
  return {
    id: IDS.app1,
    jobId: IDS.job1,
    job: makeJob(),
    status: 'needs_review',
    statusReason: null,
    bucket: 'needs_review',
    mode: 'manual',
    currentDraftId: IDS.draft1,
    runId: null,
    submittedAt: null,
    manualReportedAt: null,
    outcome: null,
    outcomeAt: null,
    outcomeNote: null,
    version: 3,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

export const QUESTIONS: FormQuestion[] = [
  {
    id: 'q_name',
    label: 'Full name',
    required: true,
    type: 'text',
    semantic: { type: 'profile', field: 'fullName' },
    sensitivity: 'none',
  },
  {
    id: 'q_salary',
    label: 'Expected salary',
    required: true,
    type: 'number',
    semantic: { type: 'answer', key: 'compensation.expected' },
    sensitivity: 'none',
    unit: { kind: 'expected', currency: 'AED', period: 'month', basis: 'gross', component: 'base' },
  },
  {
    id: 'q_auth',
    label: 'Are you legally authorised to work in the UAE?',
    required: true,
    type: 'boolean',
    sensitivity: 'work_authorization_attestation',
  },
  {
    id: 'q_notes',
    label: 'Anything else?',
    required: false,
    type: 'textarea',
    maxLength: 20,
    sensitivity: 'none',
  },
  {
    id: 'q_level',
    label: 'Seniority',
    required: true,
    type: 'single_select',
    options: [
      { value: 'mid', label: 'Mid level' },
      { value: 'senior', label: 'Senior level' },
    ],
    sensitivity: 'none',
  },
];

export function makeDraft(overrides: Partial<ApplicationDraft> = {}): ApplicationDraft {
  return {
    id: IDS.draft1,
    version: 1,
    status: 'needs_review',
    fieldsSource: 'provider_form',
    expectedFields: QUESTIONS,
    cv: { resumeId: IDS.cv1, filename: 'asha-verma-cv.pdf', versionNo: 1 },
    profileRevisionId: null,
    answers: [
      {
        questionId: 'q_name',
        status: 'resolved',
        value: 'Asha Verma',
        display: 'Asha Verma',
        source: { profileField: 'contact.fullName' },
        evidence: [{ text: 'ASHA VERMA, Backend Engineer', page: 1, line: 1, cvAssetId: IDS.cv1 }],
        conversion: null,
      },
      {
        questionId: 'q_salary',
        status: 'needs_review',
        reason: 'basis_unspecified',
        detail: 'Your saved figure is gross base pay per month.',
        suggestion: '20000',
      },
      {
        questionId: 'q_auth',
        status: 'needs_review',
        reason: 'sensitive_confirmation_required',
        detail: '',
        suggestion: 'yes',
      },
      { questionId: 'q_notes', status: 'omitted' },
      {
        questionId: 'q_level',
        status: 'resolved',
        value: 'senior',
        display: 'Senior level',
        source: { answerId: IDS.answer1 },
        evidence: [],
        conversion: null,
      },
    ],
    confirmations: [],
    consentChecklist: [
      { id: 'cv_selected', label: 'A CV is selected', required: true, satisfied: true },
      {
        id: 'answers_confirmed',
        label: 'Every required answer is confirmed',
        required: true,
        satisfied: false,
      },
    ],
    postingRevision: 'rev-posting-1',
    formRevision: 'rev-form-1',
    createdAt: AT,
    ...overrides,
  };
}

export function makeDetail(overrides: Partial<ApplicationDetail> = {}): ApplicationDetail {
  return {
    ...makeApplication(),
    draft: makeDraft(),
    autoEligibility: { eligible: false, blockers: ['A required answer needs your review.'] },
    inFlight: false,
    receipt: null,
    ...overrides,
  };
}

export function makeResume(overrides: Partial<Resume> = {}): Resume {
  return {
    id: IDS.cv1,
    versionNo: 1,
    filename: 'asha-verma-cv.pdf',
    type: 'pdf',
    sizeBytes: 120_000,
    status: 'parsed',
    statusReason: null,
    pageCount: 2,
    createdAt: AT,
    parsedAt: AT,
    isActive: true,
    actionable: { message: '', canFinishManually: false, canReplace: true },
    ...overrides,
  };
}

export function makeKit(overrides: Partial<ProfileKit> = {}): ProfileKit {
  return {
    headline: 'Backend Engineer',
    summary: 'Eight years building payment systems.',
    contact: {
      fullName: 'Asha Verma',
      email: 'asha.verma@example.com',
      phone: '+971 50 000 0000',
      location: 'Dubai',
      links: [{ kind: 'linkedin', url: 'https://www.linkedin.com/in/asha-verma-example' }],
    },
    skills: [
      { skillId: 'typescript', label: 'TypeScript' },
      { skillId: 'postgresql', label: 'PostgreSQL' },
    ],
    experience: [
      {
        title: 'Senior Engineer',
        employer: 'Contoso Pay',
        location: 'Dubai',
        start: '2021-03',
        end: 'present',
        description: 'Led the ledger team.',
      },
    ],
    education: [],
    certifications: [],
    languages: [{ name: 'English', proficiency: 'Fluent' }],
    answers: [{ label: 'Notice period', display: '30 days', answerId: IDS.answer1 }],
    cv: { resumeId: IDS.cv1, filename: 'asha-verma-cv.pdf' },
    ...overrides,
  };
}

export function makePreview(overrides: Partial<AutoRunPreview> = {}): AutoRunPreview {
  return {
    eligible: [
      {
        applicationId: IDS.app1,
        job: makeJob(),
        provider: 'greenhouse',
        tenant: 'northwind',
        employer: 'Northwind Labs',
      },
      {
        applicationId: IDS.app2,
        job: makeJob({ id: IDS.job2, title: 'Platform Engineer', company: 'Fabrikam' }),
        provider: 'greenhouse',
        tenant: 'fabrikam',
        employer: 'Fabrikam',
      },
    ],
    notEligible: [
      {
        applicationId: IDS.app3,
        job: makeJob({ id: IDS.job3, title: 'Data Engineer', company: 'Tailspin' }),
        blockers: ['This employer has not approved automatic applications.'],
      },
    ],
    providers: ['Greenhouse'],
    employers: ['Northwind Labs', 'Fabrikam'],
    cv: { resumeId: IDS.cv1, filename: 'asha-verma-cv.pdf', versionNo: 1 },
    rules: {
      titles: ['Backend Engineer', 'Platform Engineer'],
      locations: [{ city: 'Dubai', country: 'AE' }],
      routeFilter: 'easy_onsite',
      weights: { skills: 35, title: 25, location: 15, experience: 15, compensation: 10 },
    },
    answerPolicy: ['Sensitive questions are never answered automatically.'],
    caps: { perRun: 5, perDay: 10, remainingToday: 8 },
    defaultExpiresAt: '2026-12-07T09:30:00.000Z',
    consent: { textVersion: 'auto-run-v1', text: 'I allow the listed applications to be sent on my behalf.' },
    ...overrides,
  };
}

export function makeRun(overrides: Partial<AutoRun> = {}): AutoRun {
  return {
    id: IDS.run1,
    status: 'active',
    caps: { perRun: 5, perDay: 10 },
    sentCount: 0,
    expiresAt: '2026-12-07T09:30:00.000Z',
    items: [
      {
        applicationId: IDS.app1,
        job: makeJob(),
        state: 'in_flight',
        applicationStatus: 'submitting',
        inFlight: true,
      },
      {
        applicationId: IDS.app2,
        job: makeJob({ id: IDS.job2, title: 'Platform Engineer', company: 'Fabrikam' }),
        state: 'pending',
        applicationStatus: 'queued',
        inFlight: false,
      },
    ],
    counts: { total: 2, pending: 1, inFlight: 1, done: 0, review: 0, cancelled: 0, failed: 0 },
    createdAt: AT,
    pausedAt: null,
    stoppedAt: null,
    completedAt: null,
    ...overrides,
  };
}

export function makeRunEvent(seq: number, overrides: Partial<RunEvent> = {}): RunEvent {
  return {
    seq,
    runId: IDS.run1,
    applicationId: null,
    type: 'run_started',
    fromStatus: null,
    toStatus: null,
    detail: {},
    at: AT,
    ...overrides,
  };
}

export function makeAppEvent(seq: number, overrides: Partial<ApplicationEvent> = {}): ApplicationEvent {
  return {
    seq,
    runId: null,
    applicationId: IDS.app1,
    type: 'status_changed',
    fromStatus: null,
    toStatus: null,
    detail: {},
    at: AT,
    ...overrides,
  };
}

export function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: IDS.receipt1,
    applicationId: IDS.app1,
    provider: 'greenhouse',
    tenant: 'northwind',
    providerReceiptId: 'RCPT-2026-000123',
    acceptedAt: '2026-12-02T10:00:00.000Z',
    reconciled: false,
    summary: {
      sourceJobId: '42',
      formRevision: 'rev-form-1',
      questionIds: ['q_name', 'q_salary'],
      cvAssetId: IDS.cv1,
      cvSha256: 'a'.repeat(64),
      provider: {},
    },
    ...overrides,
  };
}

type Reply = (request: RecordedRequest, match: RegExpExecArray) => Response | Promise<Response>;

export interface Backend {
  api: FakeApi;
  /** Registers (or replaces) the answer for a method + path. The newest registration wins. */
  on: (method: string, path: string | RegExp, reply: Reply | object) => void;
  calls: (method: string, path: string | RegExp) => RecordedRequest[];
}

const toPattern = (path: string | RegExp): RegExp =>
  typeof path === 'string' ? new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) : path;

/** Installs the fake API as `fetch`. Unknown routes answer 404 with a message naming the route. */
export function createBackend(): Backend {
  const routes: { method: string; pattern: RegExp; reply: Reply }[] = [];
  const api = installFakeApi((request) => {
    for (const route of routes) {
      if (route.method !== request.method) continue;
      const match = route.pattern.exec(request.url.pathname);
      if (match !== null) return route.reply(request, match);
    }
    return apiError(404, 'not_found', `No fake answer for ${request.method} ${request.url.pathname}`);
  });
  return {
    api,
    on: (method, path, reply) => {
      routes.unshift({
        method,
        pattern: toPattern(path),
        reply: typeof reply === 'function' ? (reply as Reply) : () => json(200, reply),
      });
    },
    calls: (method, path) => {
      const pattern = toPattern(path);
      return api.requests.filter(
        (request) => request.method === method && pattern.test(request.url.pathname),
      );
    },
  };
}

export interface ShellHarness extends RenderResult {
  navigate: ReturnType<typeof vi.fn<(screen: ScreenId) => void>>;
  /** Re-renders the same screen with another online flag. */
  setOnline: (online: boolean) => void;
}

export function renderInShell(
  ui: ReactNode,
  options: { online?: boolean; me?: Me; screen?: ScreenId } = {},
): ShellHarness {
  const navigate = vi.fn<(screen: ScreenId) => void>();
  const shell = (online: boolean): Shell => ({
    me: options.me ?? makeMe(),
    refreshMe: () => undefined,
    screen: options.screen ?? 'review-queue',
    navigate,
    online,
  });
  const wrap = (online: boolean): ReactNode => (
    <ShellContext.Provider value={shell(online)}>{ui}</ShellContext.Provider>
  );
  const result = render(wrap(options.online ?? true));
  return { ...result, navigate, setOnline: (online) => result.rerender(wrap(online)) };
}

/** Chrome double + a stored session, so the API client sends requests as a signed-in user. */
export async function signIn(): Promise<ChromeMock> {
  const mock = installChromeMock();
  await writeSession(tokens('queue'));
  return mock;
}

export const page = <T,>(
  items: T[],
  nextCursor: string | null = null,
): { items: T[]; nextCursor: string | null } => ({
  items,
  nextCursor,
});

export const COUNTERS = {
  search: null,
  applications: { ready: 1, needsReview: 2, inProgress: 0, confirmedSubmitted: 0, manuallyReported: 0 },
};

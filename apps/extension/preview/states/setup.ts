// Dev-only preview states of the setup wizard (Profile tab) and the account screen. Each state starts
// from one of the scenarios in ../scenarios.ts and answers some routes differently.
//
// Wiring (owner of preview/main.tsx and scenarios.ts): when `?state=` names a key of SETUP_STATES,
// use `SETUP_STATES[name].base` for setupOf(...) / the signed-in session, and
// `withSetupState(name, fakeFetch(base))` as the fetch.
import type { AnswerRecord, Me, ProfileState, Resume, ResumeExtraction } from '@jaa/contracts';
import { emptyProfile } from '../../src/screens/review-cv/profile-data';
import type { Scenario } from '../scenarios';

type Reply = (url: URL, init: RequestInit | undefined) => Response | undefined;

export interface SetupPreviewState {
  /** The scenario whose session, remembered tab and other routes this state uses. */
  base: Scenario;
  /** Routes answered differently: `METHOD /path` (regular expression on the path). */
  routes: readonly [method: string, path: RegExp, reply: Reply][];
}

const NOW = '2026-12-06T09:00:00.000Z';
const CV = '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11';
const CV2 = '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c12';
const EXTRACTION = '2c5d2d77-8c2a-4c75-8f4c-8b8b7d9b3e33';
const USER = {
  id: '5f0c1f0e-5d1c-4d5b-9d53-0d7f3c1f8a01',
  email: 'asha.verma@example.com',
  displayName: 'Asha Verma',
};

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const me = (onboarding: Me['onboarding']): Me => ({
  user: USER,
  onboarding,
  env: 'production',
  features: { submissionsEnabled: false, devAuth: false },
});

const NOTHING: Me['onboarding'] = {
  hasParsedCv: false,
  activeCvId: null,
  hasApprovedProfile: false,
  questionnaireComplete: false,
  complete: false,
};

const resume = (overrides: Partial<Resume>): Resume => ({
  id: CV,
  versionNo: 1,
  filename: 'asha-verma-cv.pdf',
  type: 'pdf',
  sizeBytes: 182_000,
  status: 'parsed',
  statusReason: null,
  pageCount: 2,
  createdAt: NOW,
  parsedAt: NOW,
  isActive: false,
  actionable: { message: '', canFinishManually: false, canReplace: false },
  ...overrides,
});

function found(): ResumeExtraction['data'] {
  const data = emptyProfile();
  const field = <T>(value: T, confidence: number) => ({
    value,
    confidence,
    evidence: [],
    origin: 'extracted' as const,
    confirmed: false,
  });
  data.contact.fullName = field('Asha Verma', 0.97);
  data.contact.email = field('asha.verma@example.com', 0.95);
  data.contact.phone = field('+971 50 000 0000', 0.9);
  data.contact.location = field({ raw: 'Dubai, AE', city: 'Dubai', region: null, country: 'AE' }, 0.8);
  data.headline = field('IT Support Engineer', 0.8);
  const meta = (id: string) => ({
    id,
    origin: 'extracted' as const,
    confirmed: false,
    confidence: 0.85,
    evidence: [],
  });
  data.roles = [
    {
      ...meta('role-1'),
      title: 'IT Support Engineer',
      employer: 'Acme Gulf LLC',
      location: 'Dubai',
      start: '2019-03',
      end: 'present',
      description: null,
      skills: [],
    },
    {
      ...meta('role-2'),
      title: 'Helpdesk Technician',
      employer: 'Northwind Labs',
      location: 'Pune',
      start: '2016-05',
      end: '2019-02',
      description: null,
      skills: [],
    },
  ];
  data.skills = ['Fortinet', 'Windows Server', 'Active Directory', 'Networking', 'Office 365', 'ITIL'].map(
    (label, index) => ({
      ...meta(`skill-${index}`),
      skillId: label.toLowerCase().replace(/\s+/g, '-'),
      label,
    }),
  );
  data.education = [
    {
      ...meta('edu-1'),
      institution: 'University of Pune',
      degree: 'B.Sc.',
      field: 'Computer Science',
      start: '2012-06',
      end: '2015-05',
    },
  ];
  data.experience = { suggestedTotalMonths: 103, snapshotDate: '2026-11-30', intervals: [], notCounted: [] };
  return data;
}

const extraction = (): ResumeExtraction =>
  ({
    resumeId: CV,
    extractionId: EXTRACTION,
    data: found(),
    warnings: [],
    proposalStatus: 'pending',
    createdAt: NOW,
  }) as unknown as ResumeExtraction;

const proposalProfile: ProfileState = {
  draft: null,
  approved: null,
  activeCvId: CV,
  pendingProposals: [{ extractionId: EXTRACTION, resumeId: CV, createdAt: NOW }],
};

const answer = (record: Partial<AnswerRecord> & Pick<AnswerRecord, 'key'>): AnswerRecord =>
  ({
    id: `answer-${record.key}`,
    scope: {},
    state: 'answered',
    value: null,
    reusePermission: 'always',
    expiresAt: null,
    source: 'user',
    approvedAt: NOW,
    ...record,
  }) as unknown as AnswerRecord;

export const SETUP_STATES: Readonly<Record<string, SetupPreviewState>> = {
  /** Step 1 while the file is being read. */
  'setup-reading': {
    base: 'setup-cv',
    routes: [
      ['GET', /^\/v1\/resumes$/, () => json(200, { items: [resume({ status: 'parsing', parsedAt: null })] })],
    ],
  },
  /** Step 1 after a scan that has no text. */
  'setup-unreadable': {
    base: 'setup-cv',
    routes: [
      [
        'GET',
        /^\/v1\/resumes$/,
        () =>
          json(200, {
            items: [
              resume({
                filename: 'scan-of-my-cv.pdf',
                status: 'needs_manual',
                statusReason: 'scanned_no_text',
                parsedAt: null,
                actionable: { message: '', canFinishManually: true, canReplace: true },
              }),
            ],
          }),
      ],
    ],
  },
  /** Step 1 done: one CV was read and chosen automatically. */
  'setup-cv-done': {
    base: 'setup-cv',
    routes: [
      ['GET', /^\/v1\/me$/, () => json(200, me({ ...NOTHING, hasParsedCv: true, activeCvId: CV }))],
      ['GET', /^\/v1\/resumes$/, () => json(200, { items: [resume({ isActive: true })] })],
    ],
  },
  /** Step 1 with two readable CVs and none chosen. */
  'setup-pick-cv': {
    base: 'setup-cv',
    routes: [
      ['GET', /^\/v1\/me$/, () => json(200, me({ ...NOTHING, hasParsedCv: true }))],
      [
        'GET',
        /^\/v1\/resumes$/,
        () =>
          json(200, {
            items: [
              resume({}),
              resume({ id: CV2, versionNo: 2, filename: 'asha-verma-cv-2026.docx', type: 'docx' }),
            ],
          }),
      ],
    ],
  },
  /** Step 2 right after the first CV was read: "We read your CV" with one big button. */
  'setup-found': {
    base: 'setup-check',
    routes: [
      ['GET', /^\/v1\/resumes$/, () => json(200, { items: [resume({ isActive: true })] })],
      ['GET', /^\/v1\/profile$/, () => json(200, proposalProfile)],
      ['GET', /^\/v1\/resumes\/[^/]+\/extraction$/, () => json(200, extraction())],
    ],
  },
  /** Step 3 with some answers already given. */
  'setup-wishes-filled': {
    base: 'setup-wishes',
    routes: [
      [
        'GET',
        /^\/v1\/answers$/,
        () =>
          json(200, {
            items: [
              answer({ key: 'notice_period', value: { days: 30 } }),
              answer({
                key: 'earliest_start',
                value: { afterNoticePeriod: true },
              }),
              answer({
                key: 'work_authorization',
                scope: { country: 'AE' },
                value: { answer: 'yes', detail: null },
              }),
              answer({
                key: 'sponsorship_required',
                scope: { country: 'AE' },
                value: { answer: 'no' },
              }),
            ],
          }),
      ],
    ],
  },
};

export const isSetupState = (value: unknown): value is keyof typeof SETUP_STATES =>
  typeof value === 'string' && Object.hasOwn(SETUP_STATES, value);

/** The fake API of a setup state: its own routes first, then the base scenario's. */
export function withSetupState(name: string, base: typeof fetch): typeof fetch {
  const state = SETUP_STATES[name];
  if (state === undefined) return base;
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = init?.method ?? 'GET';
    for (const [routeMethod, path, reply] of state.routes) {
      if (routeMethod !== method || !path.test(url.pathname)) continue;
      const response = reply(url, init);
      if (response !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return response;
      }
    }
    return base(input, init);
  };
}

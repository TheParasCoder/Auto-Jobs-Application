// Synthetic sample documents for the contract tests. Invented people and companies only.
import type {
  AnswerRecord,
  AnswerRecordOf,
  ApplicationDetail,
  AutoRunPreview,
  Evidence,
  Field,
  FormSchema,
  JobSummary,
  MatchResult,
  Preferences,
  ProfileData,
  Signal,
} from '../index';

export const ID = {
  user: '0b7e2a54-6f0c-4c1d-9f3a-2d5e8b1c4a01',
  cv: '1c8f3b65-7a1d-4d2e-8a4b-3e6f9c2d5b02',
  job: '2d9a4c76-8b2e-4e3f-9b5c-4f7a0d3e6c03',
  job2: '3eab5d87-9c3f-4f4a-8c6d-5a8b1e4f7d04',
  application: '4fbc6e98-ad4a-4a5b-9d7e-6b9c2f5a8e05',
  draft: '5acd7fa9-be5b-4b6c-8e8f-7cad3a6b9f06',
  answer: '6bde8ab0-cf6c-4c7d-9f9a-8dbe4b7ca007',
  run: '7cef9bc1-da7d-4d8e-8a0b-9ecf5c8db108',
  revision: '8dfa0cd2-eb8e-4e9f-9b1c-afd06d9ec209',
  board: '9e0b1de3-fc9f-4fa0-8c2d-b0e17eafd30a',
  receipt: 'af1c2ef4-0da0-40b1-9d3e-c1f28fb0e40b',
} as const;

export const NOW = '2026-12-06T09:30:00.000Z';
export const LATER = '2026-12-06T17:30:00.000Z';

const evidence = (text: string, line: number): Evidence => ({ text, page: 1, line, cvAssetId: ID.cv });

function extracted<T>(value: T, text: string, line: number): Field<T> {
  return { value, confidence: 0.9, evidence: [evidence(text, line)], origin: 'extracted', confirmed: true };
}

const meta = (id: string, text: string, line: number) => ({
  id,
  origin: 'extracted' as const,
  confirmed: true,
  confidence: 0.8,
  evidence: [evidence(text, line)],
});

export const sampleProfile: ProfileData = {
  contact: {
    fullName: extracted('Asha Verma', 'Asha Verma', 1),
    email: extracted('asha.verma@example.com', 'asha.verma@example.com', 2),
    phone: { value: null, confidence: null, evidence: [], origin: 'extracted', confirmed: false },
    location: extracted({ raw: 'Dubai, UAE', city: 'Dubai', region: null, country: 'AE' }, 'Dubai, UAE', 3),
    links: [
      {
        ...meta('link-1', 'linkedin.com/in/asha-verma-example', 4),
        kind: 'linkedin',
        url: 'https://www.linkedin.com/in/asha-verma-example',
      },
    ],
  },
  headline: { value: 'IT Support Engineer', confidence: null, evidence: [], origin: 'user', confirmed: true },
  summary: extracted('Six years of IT support and networking.', 'Six years of IT support', 6),
  roles: [
    {
      ...meta('role-1', 'IT Support Engineer, Acme Networks, Jan 2021 - Present', 10),
      title: 'IT Support Engineer',
      employer: 'Acme Networks',
      location: 'Dubai',
      start: '2021-01',
      end: 'present',
      description: 'Supported 300 users across two offices.',
      skills: ['fortinet', 'active-directory'],
    },
    {
      ...meta('role-2', 'Helpdesk Technician, Borealis Systems, 2018 - 2020', 14),
      title: 'Helpdesk Technician',
      employer: 'Borealis Systems',
      location: null,
      start: '2018-06',
      end: '2020-12',
      description: null,
      skills: [],
    },
  ],
  skills: [
    { ...meta('skill-1', 'Fortinet', 20), skillId: 'fortinet', label: 'Fortinet' },
    { ...meta('skill-2', 'Rack cabling', 21), skillId: 'custom:rack-cabling', label: 'Rack cabling' },
  ],
  education: [
    {
      ...meta('edu-1', 'B.Sc. Computer Science, Example University', 30),
      institution: 'Example University',
      degree: 'B.Sc.',
      field: 'Computer Science',
      start: '2014-08',
      end: '2018-05',
    },
  ],
  certifications: [{ ...meta('cert-1', 'CCNA', 40), name: 'CCNA', issuer: 'Cisco', date: '2022-03' }],
  languages: [{ ...meta('lang-1', 'English', 50), name: 'English', proficiency: 'Fluent' }],
  experience: {
    suggestedTotalMonths: 102,
    snapshotDate: '2026-12-06',
    intervals: [
      { roleId: 'role-1', start: '2021-01', end: '2026-12' },
      { roleId: 'role-2', start: '2018-06', end: '2020-12' },
    ],
    notCounted: [],
  },
};

export const samplePreferences: Preferences = {
  targetTitles: ['IT Support Engineer', 'Network Engineer'],
  useSuggestedTitles: false,
  locations: [
    { city: 'Dubai', country: 'AE' },
    { city: null, country: 'IN' },
  ],
  workModes: ['onsite', 'hybrid'],
  employmentTypes: ['full_time'],
  relocation: { willing: 'conditional' },
  market: { country: 'AE', currency: 'AED' },
  routeFilter: 'easy_onsite',
  rankingWeights: { skills: 35, title: 25, location: 20, experience: 15, compensation: 5 },
  hardRules: {
    compensationMinimum: true,
    locationRequired: false,
    workModeRequired: false,
    excludeCompanies: ['Globex Staffing'],
    excludeKeywords: ['commission only'],
    sponsorshipUnavailableIsDealBreaker: true,
  },
  sources: { boardIds: [ID.board] },
  autoApply: { perRunCap: 5, perDayCap: 10 },
};

const recordBase = {
  id: ID.answer,
  state: 'answered',
  source: 'user',
  reusePermission: 'always',
  approvedAt: NOW,
  expiresAt: null,
} as const;

// Typed per variant so a wrong value shape for the key is a compile error.
const relocationAnswer: AnswerRecordOf<'relocation'> = {
  ...recordBase,
  key: 'relocation',
  scope: { country: 'AE', city: 'Dubai' },
  value: { answer: 'yes', conditions: null },
};

const workAuthorizationAnswer: AnswerRecordOf<'work_authorization'> = {
  ...recordBase,
  key: 'work_authorization',
  scope: { country: 'AE' },
  value: { answer: 'yes', detail: 'Residence visa' },
};

/** One valid record per AnswerKey, plus a withheld one. */
export const sampleAnswers: AnswerRecord[] = [
  relocationAnswer,
  {
    ...recordBase,
    key: 'compensation.expected',
    scope: { country: 'AE' },
    value: {
      money: {
        type: 'amount',
        amount: 15000,
        currency: 'AED',
        period: 'month',
        basis: 'gross',
        component: 'base',
      },
      allowPeriodConversion: true,
    },
  },
  {
    ...recordBase,
    key: 'compensation.expected',
    scope: { country: 'IN' },
    value: {
      money: {
        type: 'range',
        min: 1_800_000,
        max: 2_200_000,
        currency: 'INR',
        period: 'year',
        basis: 'gross',
        component: 'total',
      },
      allowPeriodConversion: false,
    },
  },
  { ...recordBase, key: 'compensation.current', scope: {}, state: 'prefer_not_to_say', value: null },
  { ...recordBase, key: 'notice_period', scope: {}, value: { days: 30 } },
  { ...recordBase, key: 'earliest_start', scope: {}, value: { afterNoticePeriod: true } },
  { ...recordBase, key: 'earliest_start', scope: {}, value: { date: '2027-01-15' } },
  { ...recordBase, key: 'experience.total', scope: {}, value: { months: 102 } },
  { ...recordBase, key: 'experience.skill', scope: { skillId: 'fortinet' }, value: { months: 30 } },
  workAuthorizationAnswer,
  { ...recordBase, key: 'sponsorship_required', scope: { country: 'IN' }, value: { answer: 'no' } },
  {
    ...recordBase,
    key: 'custom',
    scope: { fingerprint: 'a3f1c2d4e5b60718' },
    reusePermission: 'ask_each_time',
    expiresAt: LATER,
    value: { text: 'I enjoy solving network problems under pressure.' },
  },
];

/** A provider form with sensitive questions and unit-bearing questions. */
export const sampleForm: FormSchema = {
  provider: 'sample_employer',
  tenant: 'acme-demo',
  sourceJobId: 'se-1001',
  revision: 'rev-7',
  fetchedAt: NOW,
  questions: [
    {
      id: 'q-name',
      label: 'Full name',
      required: true,
      type: 'text',
      maxLength: 200,
      semantic: { type: 'profile', field: 'fullName' },
      sensitivity: 'none',
    },
    {
      id: 'q-cv',
      label: 'CV',
      required: true,
      type: 'file',
      semantic: { type: 'cv_file' },
      sensitivity: 'none',
    },
    {
      id: 'q-salary',
      label: 'Expected monthly salary (AED, gross, base)',
      required: true,
      type: 'number',
      semantic: { type: 'answer', key: 'compensation.expected', scope: { country: 'AE' } },
      sensitivity: 'none',
      unit: {
        kind: 'expected',
        currency: 'AED',
        period: 'month',
        basis: 'gross',
        component: 'base',
        scale: 'unit',
      },
    },
    {
      id: 'q-ctc',
      label: 'Expected CTC (LPA)',
      required: false,
      type: 'number',
      semantic: { type: 'answer', key: 'compensation.expected' },
      sensitivity: 'none',
      unit: {
        kind: 'expected',
        currency: 'INR',
        period: 'year',
        basis: 'gross',
        component: 'total',
        scale: 'lakh',
      },
    },
    {
      id: 'q-fortinet',
      label: 'Years of Fortinet experience',
      required: true,
      type: 'number',
      semantic: { type: 'answer', key: 'experience.skill', scope: { skillId: 'fortinet' } },
      sensitivity: 'none',
      unit: { timeUnit: 'years' },
    },
    {
      id: 'q-sponsorship',
      label: 'Do you require visa sponsorship?',
      required: true,
      type: 'single_select',
      options: [
        { value: 'yes', label: 'Yes' },
        { value: 'no', label: 'No' },
      ],
      sensitivity: 'sponsorship_attestation',
    },
    {
      id: 'q-declaration',
      label: 'I declare that the information given is accurate.',
      required: true,
      type: 'boolean',
      sensitivity: 'legal_declaration',
    },
  ],
};

const signal = (weight: number, score: number | null): Signal => ({
  known: score !== null,
  score,
  weight,
  explanation: score === null ? 'The posting does not say.' : 'Matched on evidence.',
  matched: score === null ? [] : ['fortinet'],
  missing: [],
});

export const sampleMatch: MatchResult = {
  relevant: true,
  score: 82.4,
  coverage: 0.95,
  signals: {
    skills: signal(35, 0.75),
    title: signal(25, 1),
    location: signal(20, 1),
    experience: signal(15, 0.6),
    compensation: signal(5, null),
  },
  classification: 'needs_review',
  reasons: ['Title matches a target title'],
  missingRequirements: ['Compensation is not stated and is a hard rule'],
  dealBreakers: [],
  autoEligible: false,
  autoBlockers: ['route_not_verified'],
};

export const sampleJob: JobSummary = {
  id: ID.job,
  title: 'Network Engineer',
  company: 'Acme Networks',
  locationText: 'Dubai, United Arab Emirates',
  city: 'Dubai',
  country: 'AE',
  workMode: 'onsite',
  employmentType: 'full_time',
  compensation: { min: 12000, max: 16000, currency: 'AED', period: 'month' },
  route: {
    type: 'native',
    evidence: { source: 'integration_verified', detail: 'Sample employer integration' },
  },
  status: 'active',
  sourceKind: 'feed',
  publishedAt: NOW,
  lastSeenAt: NOW,
};

export const sampleApplicationDetail: ApplicationDetail = {
  id: ID.application,
  jobId: ID.job,
  job: sampleJob,
  status: 'needs_review',
  statusReason: null,
  bucket: 'needs_review',
  mode: null,
  currentDraftId: ID.draft,
  runId: null,
  submittedAt: null,
  manualReportedAt: null,
  outcome: null,
  outcomeAt: null,
  outcomeNote: null,
  version: 3,
  createdAt: NOW,
  updatedAt: NOW,
  draft: {
    id: ID.draft,
    version: 1,
    status: 'needs_review',
    fieldsSource: 'provider_form',
    expectedFields: sampleForm.questions,
    cv: { resumeId: ID.cv, filename: 'asha-verma-cv.pdf', versionNo: 1 },
    profileRevisionId: ID.revision,
    answers: [
      {
        questionId: 'q-name',
        status: 'resolved',
        value: 'Asha Verma',
        display: 'Asha Verma',
        source: { profileField: 'fullName' },
        evidence: [evidence('Asha Verma', 1)],
        conversion: null,
      },
      {
        questionId: 'q-fortinet',
        status: 'resolved',
        value: 2.5,
        display: '2.5 years (30 months)',
        source: { answerId: ID.answer },
        evidence: [],
        conversion: { description: '30 months shown as 2.5 years' },
      },
      { questionId: 'q-ctc', status: 'omitted' },
      {
        questionId: 'q-sponsorship',
        status: 'needs_review',
        reason: 'sensitive_confirmation_required',
        detail: 'Sponsorship attestations need your confirmation for this job.',
        suggestion: 'no',
      },
    ],
    confirmations: [{ questionId: 'q-name', confirmedAt: NOW, savedAnswerId: null }],
    consentChecklist: [
      { id: 'cv_selected', label: 'A parsed CV is selected', required: true, satisfied: true },
      { id: 'sensitive_confirmed', label: 'Sensitive questions confirmed', required: true, satisfied: false },
    ],
    postingRevision: 'c0ffee',
    formRevision: 'rev-7',
    createdAt: NOW,
  },
  autoEligibility: { eligible: false, blockers: ['required_answer_needs_review'] },
  inFlight: false,
  receipt: null,
};

export const sampleRunPreview: AutoRunPreview = {
  eligible: [
    {
      applicationId: ID.application,
      job: sampleJob,
      provider: 'sample_employer',
      tenant: 'acme-demo',
      employer: 'Acme Networks',
    },
  ],
  notEligible: [
    { applicationId: ID.run, job: { ...sampleJob, id: ID.job2 }, blockers: ['required_answer_needs_review'] },
  ],
  providers: ['Sample Employer'],
  employers: ['Acme Networks'],
  cv: { resumeId: ID.cv, filename: 'asha-verma-cv.pdf', versionNo: 1 },
  rules: {
    titles: ['IT Support Engineer'],
    locations: [{ city: 'Dubai', country: 'AE' }],
    routeFilter: 'easy_onsite',
    weights: { skills: 35, title: 25, location: 20, experience: 15, compensation: 5 },
  },
  answerPolicy: ['Sensitive questions are never answered automatically.'],
  caps: { perRun: 5, perDay: 10, remainingToday: 10 },
  defaultExpiresAt: LATER,
  consent: { textVersion: '2026-12', text: 'I authorise this bounded run.' },
};

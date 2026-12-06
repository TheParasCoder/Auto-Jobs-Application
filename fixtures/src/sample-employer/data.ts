import type { EmploymentType, FormQuestion, PayPeriod, WorkMode } from '@jaa/contracts';

/** A job as the sample employer is seeded with it. Everything here is invented. */
export interface SampleEmployerJob {
  readonly id: string;
  readonly requisitionId: string;
  readonly title: string;
  /** Display text, e.g. `Dubai, UAE`. */
  readonly location: string;
  readonly city: string;
  /** ISO 3166-1 alpha-2. */
  readonly countryCode: string;
  readonly workMode: WorkMode;
  readonly employmentType: EmploymentType;
  /** Plain text; paragraphs are separated by a blank line. */
  readonly description: string;
  readonly postedAt: string;
  readonly updatedAt: string;
  readonly status: 'open' | 'closed';
  readonly compensation?: {
    readonly min: number | null;
    readonly max: number | null;
    readonly currency: string;
    readonly period: PayPeriod;
  };
  /** The application form. Question ids are stable: tests and the adapter documentation refer to them. */
  readonly questions: readonly FormQuestion[];
}

export interface SampleEmployerTenant {
  readonly id: string;
  readonly company: string;
  readonly jobs: readonly SampleEmployerJob[];
}

/** The shared key of the fixture service outside staging. It protects nothing: every byte behind it is synthetic. */
export const SAMPLE_EMPLOYER_DEV_API_KEY = 'se-dev-key-acme-demo-not-a-secret';

export const SAMPLE_EMPLOYER_TENANT_ID = 'acme-demo';

/** Stable question ids of the seeded forms. */
export const SAMPLE_EMPLOYER_QUESTION_IDS = {
  fullName: 'full_name',
  email: 'email',
  phone: 'phone',
  resume: 'resume',
  relocation: 'relocation',
  expectedSalary: 'expected_salary',
  noticePeriodDays: 'notice_period_days',
  fortinetYears: 'fortinet_years',
  sponsorshipRequired: 'sponsorship_required',
  accuracyDeclaration: 'accuracy_declaration',
  crestronYears: 'crestron_years',
  coverNote: 'cover_note',
  expectedCtcLpa: 'expected_ctc_lpa',
  currentCtcLpa: 'current_ctc_lpa',
} as const;

const Q = SAMPLE_EMPLOYER_QUESTION_IDS;

// --- Question building blocks ---------------------------------------------------------------

const CONTACT_QUESTIONS: readonly FormQuestion[] = [
  {
    id: Q.fullName,
    label: 'Full name',
    required: true,
    type: 'text',
    maxLength: 200,
    semantic: { type: 'profile', field: 'fullName' },
    sensitivity: 'none',
  },
  {
    id: Q.email,
    label: 'Email address',
    required: true,
    type: 'text',
    maxLength: 254,
    semantic: { type: 'profile', field: 'email' },
    sensitivity: 'none',
  },
  {
    id: Q.phone,
    label: 'Phone number (with country code)',
    required: true,
    type: 'text',
    maxLength: 40,
    semantic: { type: 'profile', field: 'phone' },
    sensitivity: 'none',
  },
  {
    id: Q.resume,
    label: 'CV (PDF or DOCX)',
    required: true,
    type: 'file',
    semantic: { type: 'cv_file' },
    sensitivity: 'none',
  },
];

const YES_NO = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
];

function relocationQuestion(city: string): FormQuestion {
  return {
    id: Q.relocation,
    label: `Are you willing to relocate to ${city}, UAE?`,
    required: true,
    type: 'single_select',
    options: YES_NO,
    semantic: { type: 'answer', key: 'relocation', scope: { country: 'AE', city } },
    sensitivity: 'none',
  };
}

/** Every unit field stated: a saved AED / month / gross / base answer resolves without a conversion. */
const EXPECTED_SALARY_AED: FormQuestion = {
  id: Q.expectedSalary,
  label: 'Expected monthly salary (AED, gross, base salary)',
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
};

/** Neither gross/net nor base/total is stated: the resolver must answer `basis_unspecified`. */
const EXPECTED_SALARY_NO_BASIS: FormQuestion = {
  id: Q.expectedSalary,
  label: 'Expected monthly salary (AED)',
  required: true,
  type: 'number',
  semantic: { type: 'answer', key: 'compensation.expected', scope: { country: 'AE' } },
  sensitivity: 'none',
  unit: { kind: 'expected', currency: 'AED', period: 'month' },
};

const NOTICE_PERIOD: FormQuestion = {
  id: Q.noticePeriodDays,
  label: 'Notice period (days)',
  required: true,
  type: 'number',
  semantic: { type: 'answer', key: 'notice_period' },
  sensitivity: 'none',
  unit: { timeUnit: 'days' },
};

const FORTINET_YEARS: FormQuestion = {
  id: Q.fortinetYears,
  label: 'Years of hands-on Fortinet experience',
  required: true,
  type: 'number',
  semantic: { type: 'answer', key: 'experience.skill', scope: { skillId: 'fortinet' } },
  sensitivity: 'none',
  unit: { timeUnit: 'years' },
};

const CRESTRON_YEARS: FormQuestion = {
  id: Q.crestronYears,
  label: 'Years of hands-on Crestron experience',
  required: true,
  type: 'number',
  semantic: { type: 'answer', key: 'experience.skill', scope: { skillId: 'crestron' } },
  sensitivity: 'none',
  unit: { timeUnit: 'years' },
};

/** A free-text question: no semantic, so it is never answered from saved data without the candidate. */
const COVER_NOTE: FormQuestion = {
  id: Q.coverNote,
  label: 'Cover note (optional)',
  required: false,
  type: 'textarea',
  maxLength: 2000,
  sensitivity: 'none',
};

/** Sensitive: a saved sponsorship preference must never answer this; the candidate confirms it per job. */
const SPONSORSHIP_ATTESTATION: FormQuestion = {
  id: Q.sponsorshipRequired,
  label: 'Will you require the company to sponsor your UAE work visa?',
  required: true,
  type: 'single_select',
  options: YES_NO,
  semantic: { type: 'answer', key: 'sponsorship_required', scope: { country: 'AE' } },
  sensitivity: 'sponsorship_attestation',
};

/** Sensitive: must be `true` to be accepted. */
const ACCURACY_DECLARATION: FormQuestion = {
  id: Q.accuracyDeclaration,
  label: 'I declare that the information in this application is true and complete.',
  required: true,
  type: 'boolean',
  sensitivity: 'legal_declaration',
};

/** INR / year / gross / total printed in lakh ("LPA"): an AED monthly answer must not be reused here. */
const EXPECTED_CTC_LPA: FormQuestion = {
  id: Q.expectedCtcLpa,
  label: 'Expected CTC (LPA: INR lakh per year, gross, total package)',
  required: true,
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
};

/** Optional: current pay may be withheld. */
const CURRENT_CTC_LPA: FormQuestion = {
  id: Q.currentCtcLpa,
  label: 'Current CTC (LPA: INR lakh per year, gross, total package)',
  required: false,
  type: 'number',
  semantic: { type: 'answer', key: 'compensation.current' },
  sensitivity: 'none',
  unit: {
    kind: 'current',
    currency: 'INR',
    period: 'year',
    basis: 'gross',
    component: 'total',
    scale: 'lakh',
  },
};

/** The simple form of `se-1002` and `se-1007` to `se-1010`: every question is resolvable from saved data. */
function simpleForm(city: string): readonly FormQuestion[] {
  return [...CONTACT_QUESTIONS, relocationQuestion(city), EXPECTED_SALARY_AED, NOTICE_PERIOD];
}

// --- Jobs -----------------------------------------------------------------------------------

const DUBAI = { location: 'Dubai, UAE', city: 'Dubai', countryCode: 'AE' } as const;
const ABU_DHABI = { location: 'Abu Dhabi, UAE', city: 'Abu Dhabi', countryCode: 'AE' } as const;
const BENGALURU = { location: 'Bengaluru, India', city: 'Bengaluru', countryCode: 'IN' } as const;

const ABOUT =
  'Acme Networks designs, builds and runs enterprise networks and workplace technology for customers across the Gulf and India.';

const ACME_DEMO_JOBS: readonly SampleEmployerJob[] = [
  {
    id: 'se-1001',
    requisitionId: 'REQ-1042',
    title: 'Network Engineer',
    ...DUBAI,
    workMode: 'onsite',
    employmentType: 'full_time',
    description: [
      ABOUT,
      'You will run the campus and branch networks of our Dubai customers: Fortinet FortiGate firewalls, Cisco switching, site-to-site and remote-access VPN, and the core services they depend on (TCP/IP, DNS, DHCP).',
      'We are looking for three or more years of hands-on network engineering, a CCNA or equivalent, and an ITIL way of working. Fortinet NSE 4 is a plus.',
    ].join('\n\n'),
    postedAt: '2026-11-18T06:00:00.000Z',
    updatedAt: '2026-11-25T06:00:00.000Z',
    status: 'open',
    compensation: { min: 14_000, max: 18_000, currency: 'AED', period: 'month' },
    questions: [
      ...CONTACT_QUESTIONS,
      relocationQuestion('Dubai'),
      EXPECTED_SALARY_AED,
      FORTINET_YEARS,
      NOTICE_PERIOD,
      SPONSORSHIP_ATTESTATION,
      ACCURACY_DECLARATION,
    ],
  },
  {
    id: 'se-1002',
    requisitionId: 'REQ-1051',
    title: 'IT Support Engineer',
    ...DUBAI,
    workMode: 'onsite',
    employmentType: 'full_time',
    description: [
      ABOUT,
      'You will be the first line for a 300-person office in Dubai: Windows and Microsoft 365 support, Active Directory accounts and groups, Wi-Fi and meeting rooms, and tickets handled the ITIL way.',
      'We are looking for two or more years in IT support, solid TCP/IP, DNS and DHCP basics, and clear written English.',
    ].join('\n\n'),
    postedAt: '2026-11-20T06:00:00.000Z',
    updatedAt: '2026-11-20T06:00:00.000Z',
    status: 'open',
    compensation: { min: 9_000, max: 12_000, currency: 'AED', period: 'month' },
    questions: simpleForm('Dubai'),
  },
  {
    id: 'se-1003',
    requisitionId: 'REQ-1052',
    title: 'AV Support Engineer',
    ...ABU_DHABI,
    workMode: 'onsite',
    employmentType: 'full_time',
    description: [
      ABOUT,
      'You will keep the meeting rooms and event spaces of our Abu Dhabi customers working: Crestron control systems, Zoom Rooms, displays, microphones and the network behind them.',
      'We are looking for hands-on Crestron experience, comfort with IP networking, and a calm manner in front of an audience.',
    ].join('\n\n'),
    postedAt: '2026-11-21T06:00:00.000Z',
    updatedAt: '2026-11-21T06:00:00.000Z',
    status: 'open',
    questions: [...CONTACT_QUESTIONS, CRESTRON_YEARS, COVER_NOTE],
  },
  {
    id: 'se-1004',
    requisitionId: 'REQ-1053',
    title: 'Network Security Engineer',
    ...BENGALURU,
    workMode: 'hybrid',
    employmentType: 'full_time',
    description: [
      ABOUT,
      'You will join the security operations team in Bengaluru: Fortinet FortiGate policy and VPN changes, firewall reviews, and incident response with the network team.',
      'We are looking for four or more years in network security and a Fortinet NSE 4 or comparable certification.',
    ].join('\n\n'),
    postedAt: '2026-11-22T06:00:00.000Z',
    updatedAt: '2026-11-22T06:00:00.000Z',
    status: 'open',
    compensation: { min: 1_600_000, max: 2_200_000, currency: 'INR', period: 'year' },
    questions: [...CONTACT_QUESTIONS, EXPECTED_CTC_LPA, CURRENT_CTC_LPA],
  },
  {
    id: 'se-1005',
    requisitionId: 'REQ-1054',
    title: 'Helpdesk Technician',
    ...DUBAI,
    workMode: 'onsite',
    employmentType: 'full_time',
    description: [
      ABOUT,
      'First-line helpdesk for our Dubai service desk: password resets, Microsoft 365 questions and hardware swaps.',
      'This position has been filled.',
    ].join('\n\n'),
    postedAt: '2026-10-05T06:00:00.000Z',
    updatedAt: '2026-11-12T06:00:00.000Z',
    status: 'closed',
    questions: [],
  },
  {
    id: 'se-1006',
    requisitionId: 'REQ-1055',
    title: 'Systems Administrator',
    ...DUBAI,
    workMode: 'onsite',
    employmentType: 'full_time',
    description: [
      ABOUT,
      'You will run Windows Server, Active Directory and Microsoft 365 for our Dubai office and two customer sites, including patching, backups and access reviews.',
      'We are looking for three or more years of Windows Server administration and scripting experience.',
    ].join('\n\n'),
    postedAt: '2026-11-23T06:00:00.000Z',
    updatedAt: '2026-11-23T06:00:00.000Z',
    status: 'open',
    questions: [...CONTACT_QUESTIONS, EXPECTED_SALARY_NO_BASIS],
  },
  {
    id: 'se-1007',
    requisitionId: 'REQ-1056',
    title: 'IT Support Specialist',
    ...DUBAI,
    workMode: 'onsite',
    employmentType: 'full_time',
    description: [
      ABOUT,
      'Second-line IT support for our Dubai customers: Microsoft 365, Active Directory, Windows laptops, printers and Wi-Fi, with on-site visits when a ticket needs hands.',
      'We are looking for two or more years in IT support and an ITIL foundation.',
    ].join('\n\n'),
    postedAt: '2026-11-24T06:00:00.000Z',
    updatedAt: '2026-11-24T06:00:00.000Z',
    status: 'open',
    compensation: { min: 8_500, max: 11_500, currency: 'AED', period: 'month' },
    questions: simpleForm('Dubai'),
  },
  {
    id: 'se-1008',
    requisitionId: 'REQ-1057',
    title: 'Network Support Engineer',
    ...ABU_DHABI,
    workMode: 'onsite',
    employmentType: 'full_time',
    description: [
      ABOUT,
      'You will support the networks of our Abu Dhabi customers: Cisco switching, Fortinet firewalls, VPN and Wi-Fi troubleshooting, and changes raised through the service desk.',
      'We are looking for two or more years of network support and a CCNA.',
    ].join('\n\n'),
    postedAt: '2026-11-25T06:00:00.000Z',
    updatedAt: '2026-11-25T06:00:00.000Z',
    status: 'open',
    compensation: { min: 10_000, max: 13_000, currency: 'AED', period: 'month' },
    questions: simpleForm('Abu Dhabi'),
  },
  {
    id: 'se-1009',
    requisitionId: 'REQ-1058',
    title: 'Desktop Support Engineer',
    ...DUBAI,
    workMode: 'onsite',
    employmentType: 'full_time',
    description: [
      ABOUT,
      'Desk-side support in Dubai: Windows imaging, Microsoft 365, Active Directory, meeting-room equipment and first-level network checks (DNS, DHCP, Wi-Fi).',
      'We are looking for two or more years of desktop or IT support.',
    ].join('\n\n'),
    postedAt: '2026-11-26T06:00:00.000Z',
    updatedAt: '2026-11-26T06:00:00.000Z',
    status: 'open',
    compensation: { min: 8_000, max: 10_500, currency: 'AED', period: 'month' },
    questions: simpleForm('Dubai'),
  },
  {
    id: 'se-1010',
    requisitionId: 'REQ-1059',
    title: 'Junior Network Engineer',
    ...ABU_DHABI,
    workMode: 'onsite',
    employmentType: 'full_time',
    description: [
      ABOUT,
      'You will work with the senior engineers in Abu Dhabi on Cisco switching, Fortinet FortiGate firewalls, VPN and TCP/IP troubleshooting, and learn our change process.',
      'We are looking for one or more years of network or IT support experience and a CCNA.',
    ].join('\n\n'),
    postedAt: '2026-11-27T06:00:00.000Z',
    updatedAt: '2026-11-27T06:00:00.000Z',
    status: 'open',
    compensation: { min: 9_000, max: 11_000, currency: 'AED', period: 'month' },
    questions: simpleForm('Abu Dhabi'),
  },
];

export const ACME_DEMO_TENANT: SampleEmployerTenant = {
  id: SAMPLE_EMPLOYER_TENANT_ID,
  company: 'Acme Networks',
  jobs: ACME_DEMO_JOBS,
};

export const SAMPLE_EMPLOYER_TENANTS: readonly SampleEmployerTenant[] = [ACME_DEMO_TENANT];

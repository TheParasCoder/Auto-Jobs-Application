// Synthetic candidate used by the rule tests of this package. Everything here is invented.
import type {
  AnswerRecord,
  AnswerRecordOf,
  AnswerValueOf,
  Evidence,
  Field,
  Money,
  Preferences,
  ProfileData,
} from '@jaa/contracts';
import { DEFAULT_PREFERENCES } from '@jaa/contracts';

export const NOW = new Date('2026-12-06T09:00:00.000Z');
export const CV_ASSET_ID = '7b0c1c7e-2f6a-4c58-9d0e-3a1b2c3d4e5f';

export function evidence(text: string): Evidence {
  return { text, page: 1, line: 1, cvAssetId: CV_ASSET_ID };
}

export function extracted<T>(value: T, snippet: string, confirmed = true): Field<T> {
  return { value, confidence: 0.9, evidence: [evidence(snippet)], origin: 'extracted', confirmed };
}

function skill(id: string, skillId: string, label: string): ProfileData['skills'][number] {
  return {
    id,
    origin: 'extracted',
    confirmed: true,
    confidence: 0.9,
    evidence: [evidence(label)],
    skillId,
    label,
  };
}

export function ashaProfile(): ProfileData {
  return {
    contact: {
      fullName: extracted('Asha Verma', 'Asha Verma'),
      email: extracted('asha.verma@example.com', 'asha.verma@example.com'),
      phone: extracted('+91 98765 43210', '+91 98765 43210'),
      location: extracted(
        { raw: 'Bengaluru, India', city: 'Bengaluru', region: 'Karnataka', country: 'IN' },
        'Bengaluru, India',
      ),
      links: [
        {
          id: 'link-1',
          origin: 'extracted',
          confirmed: true,
          confidence: 0.9,
          evidence: [evidence('linkedin.example.com/in/asha-verma')],
          kind: 'linkedin',
          url: 'https://linkedin.example.com/in/asha-verma',
        },
      ],
    },
    headline: extracted('IT Support Engineer · 6 years', 'IT Support Engineer'),
    summary: { value: null, confidence: null, evidence: [], origin: 'manual', confirmed: false },
    roles: [
      {
        id: 'role-1',
        origin: 'extracted',
        confirmed: true,
        confidence: 0.9,
        evidence: [evidence('IT Support Engineer, Acme Networks')],
        title: 'IT Support Engineer',
        employer: 'Acme Networks',
        location: 'Bengaluru, India',
        start: '2022-07',
        end: 'present',
        description: 'Supported 300 users.',
        skills: ['active-directory', 'microsoft-365'],
      },
      {
        id: 'role-2',
        origin: 'extracted',
        confirmed: true,
        confidence: 0.9,
        evidence: [evidence('Network Support Technician, Globex Systems')],
        title: 'Network Support Technician',
        employer: 'Globex Systems',
        location: 'Pune, India',
        start: '2020-06',
        end: '2022-06',
        description: null,
        skills: ['fortinet', 'cisco'],
      },
    ],
    skills: [
      skill('skill-1', 'fortinet', 'Fortinet'),
      skill('skill-2', 'cisco', 'Cisco'),
      skill('skill-3', 'active-directory', 'Active Directory'),
      skill('skill-4', 'microsoft-365', 'Microsoft 365'),
      skill('skill-5', 'tcp-ip', 'TCP/IP'),
      skill('skill-6', 'dns', 'DNS'),
      skill('skill-7', 'dhcp', 'DHCP'),
      skill('skill-8', 'itil', 'ITIL'),
    ],
    education: [],
    certifications: [
      {
        id: 'cert-1',
        origin: 'extracted',
        confirmed: true,
        confidence: 0.9,
        evidence: [evidence('CCNA')],
        name: 'CCNA',
        issuer: 'Cisco',
        date: '2021-03',
      },
    ],
    languages: [],
    experience: {
      suggestedTotalMonths: 79,
      snapshotDate: '2026-12-01',
      intervals: [
        { roleId: 'role-2', start: '2020-06', end: '2022-06' },
        { roleId: 'role-1', start: '2022-07', end: '2026-12' },
      ],
      notCounted: [],
    },
  };
}

let nextId = 0;

/** A deterministic, RFC-shaped id for the n-th record a test builds. */
function recordId(): string {
  nextId += 1;
  return `00000000-0000-4000-8000-${String(nextId).padStart(12, '0')}`;
}

type Overrides = Partial<
  Pick<AnswerRecord, 'id' | 'state' | 'reusePermission' | 'approvedAt' | 'expiresAt' | 'source'>
>;

/** An answered, always-reusable record unless `overrides` says otherwise. `value: null` needs a non-answered state. */
export function answer<K extends AnswerRecord['key']>(
  key: K,
  scope: AnswerRecordOf<K>['scope'],
  value: AnswerValueOf<K> | null,
  overrides: Overrides = {},
): AnswerRecord {
  // The union is discriminated on `key`; a generic builder cannot prove the pairing to the compiler.
  return {
    id: recordId(),
    key,
    scope,
    state: value === null ? 'prefer_not_to_say' : 'answered',
    value,
    source: 'user',
    reusePermission: 'always',
    approvedAt: '2026-11-01T10:00:00.000Z',
    expiresAt: null,
    ...overrides,
  } as AnswerRecord;
}

export const AED_MONTHLY: Money = {
  type: 'amount',
  amount: 15_000,
  currency: 'AED',
  period: 'month',
  basis: 'gross',
  component: 'base',
};

/** Asha's saved answers. Current pay is withheld; there is no per-skill record except Fortinet. */
export function ashaAnswers(): AnswerRecord[] {
  return [
    answer('relocation', { country: 'AE', city: 'Dubai' }, { answer: 'yes', conditions: null }),
    answer('compensation.expected', { country: 'AE' }, { money: AED_MONTHLY, allowPeriodConversion: false }),
    answer('compensation.current', {}, null),
    answer('notice_period', {}, { days: 30 }),
    answer('earliest_start', {}, { afterNoticePeriod: true }),
    answer('experience.total', {}, { months: 78 }),
    answer('experience.skill', { skillId: 'fortinet' }, { months: 30 }),
    answer('work_authorization', { country: 'AE' }, { answer: 'no', detail: null }),
    answer('sponsorship_required', { country: 'AE' }, { answer: 'yes' }),
  ];
}

export function ashaPreferences(overrides: Partial<Preferences> = {}): Preferences {
  return {
    ...DEFAULT_PREFERENCES,
    rankingWeights: { ...DEFAULT_PREFERENCES.rankingWeights },
    hardRules: { ...DEFAULT_PREFERENCES.hardRules, excludeCompanies: [], excludeKeywords: [] },
    targetTitles: ['IT Support Engineer', 'Network Engineer'],
    locations: [{ city: 'Dubai', country: 'AE' }],
    workModes: ['onsite', 'hybrid'],
    employmentTypes: ['full_time'],
    relocation: { willing: 'yes' },
    market: { country: 'AE', currency: 'AED' },
    ...overrides,
  };
}

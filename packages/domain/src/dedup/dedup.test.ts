import { describe, expect, it } from 'vitest';

import type { DuplicateCandidate } from './index';
import {
  normalizeCompany,
  probableDuplicate,
  reliableIdentityKeys,
  requisitionKey,
  sameCompany,
  sameReliableIdentity,
  sourceKey,
} from './index';

function posting(overrides: Partial<DuplicateCandidate> = {}): DuplicateCandidate {
  return {
    provider: 'greenhouse',
    tenant: 'acme',
    sourceJobId: '4001',
    title: 'Network Engineer',
    company: 'Acme Networks',
    locationText: 'Dubai, UAE',
    requisitionId: null,
    originalUrl: 'https://boards.greenhouse.io/acme/jobs/4001',
    applyUrl: 'https://boards.greenhouse.io/acme/jobs/4001#app',
    ...overrides,
  };
}

/** The same vacancy as `posting()` as another board would list it. */
function elsewhere(overrides: Partial<DuplicateCandidate> = {}): DuplicateCandidate {
  return posting({
    provider: 'lever',
    tenant: 'acme-networks',
    sourceJobId: 'a1b2',
    originalUrl: 'https://jobs.lever.co/acme-networks/a1b2',
    applyUrl: 'https://jobs.lever.co/acme-networks/a1b2/apply',
    ...overrides,
  });
}

describe('normalizeCompany', () => {
  it.each<[string, string]>([
    ['Acme Networks', 'acme networks'],
    ['ACME NETWORKS', 'acme networks'],
    ['Acme Networks Inc.', 'acme networks'],
    ['Acme Networks, Inc', 'acme networks'],
    ['Acme Networks LLC', 'acme networks'],
    ['Acme Networks L.L.C.', 'acme networks'],
    ['Acme Networks Pvt. Ltd.', 'acme networks'],
    ['Acme Networks Private Limited', 'acme networks'],
    ['Acme Networks FZ-LLC', 'acme networks'],
    ['Acme Networks FZCO', 'acme networks'],
    ['Acme Networks GmbH', 'acme networks'],
    ['Acme Networks S.A.', 'acme networks'],
    ['Acme Networks PLC', 'acme networks'],
    ['Acme Networks Co., Ltd.', 'acme networks'],
    ['The Acme Networks Company', 'acme networks'],
    ['  Acme   Networks  ', 'acme networks'],
    ['Acme-Networks', 'acme networks'],
    ['Globex Systems Pte Ltd', 'globex systems'],
    ['Smith & Co.', 'smith'],
    ['Johnson & Johnson', 'johnson and johnson'],
    ['Johnson and Johnson', 'johnson and johnson'],
    ["McDonald's Corporation", 'mcdonalds'],
    ['Société Générale S.A.', 'societe generale'],
    ['Umbrella Facilities W.L.L', 'umbrella facilities'],
    ['Limited', 'limited'],
    ['Inc', 'inc'],
    ['The', 'the'],
    ['!!!', ''],
    ['', ''],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeCompany(input)).toBe(expected);
  });

  it('keeps different companies apart', () => {
    expect(sameCompany('Acme Networks Inc.', 'ACME Networks LLC')).toBe(true);
    expect(sameCompany('Acme Networks', 'Acme Network Services')).toBe(false);
    expect(sameCompany('Acme Group', 'Acme')).toBe(false);
    expect(sameCompany('', '')).toBe(false);
  });
});

describe('requisitionKey', () => {
  it('joins the normalised company and requisition id', () => {
    expect(requisitionKey('Acme Networks Inc.', ' REQ-1042 ')).toBe('req:acme networks|req-1042');
    expect(requisitionKey('ACME NETWORKS', 'req-1042')).toBe(requisitionKey('Acme Networks LLC', 'REQ-1042'));
  });

  it.each<[string, string | null]>([
    ['Acme Networks', null],
    ['Acme Networks', ''],
    ['Acme Networks', '   '],
    ['', 'REQ-1042'],
    ['???', 'REQ-1042'],
  ])('is null for (%j, %j)', (company, requisitionId) => {
    expect(requisitionKey(company, requisitionId)).toBeNull();
  });

  it('differs per company for the same number', () => {
    expect(requisitionKey('Acme Networks', '1042')).not.toBe(requisitionKey('Globex Systems', '1042'));
  });
});

describe('reliableIdentityKeys', () => {
  it('lists the source triple, both canonical URLs and the requisition', () => {
    expect(
      reliableIdentityKeys(
        posting({
          requisitionId: 'REQ-7',
          originalUrl: 'https://boards.greenhouse.io/acme/jobs/4001?gh_src=abc',
          applyUrl: 'https://careers.acme.example/apply/4001/',
        }),
      ),
    ).toEqual([
      'src:greenhouse|acme|4001',
      'url:https://careers.acme.example/apply/4001',
      'url:https://boards.greenhouse.io/acme/jobs/4001',
      'req:acme networks|req-7',
    ]);
  });

  it('does not repeat equal URLs and skips missing parts', () => {
    expect(reliableIdentityKeys(posting())).toEqual([
      'src:greenhouse|acme|4001',
      'url:https://boards.greenhouse.io/acme/jobs/4001',
    ]);
    expect(reliableIdentityKeys(posting({ applyUrl: null, originalUrl: 'not a url' }))).toEqual([
      'src:greenhouse|acme|4001',
    ]);
  });

  it('never uses a bare site address as an identity', () => {
    const keys = reliableIdentityKeys(
      posting({ applyUrl: 'https://careers.acme.example/', originalUrl: 'https://careers.acme.example' }),
    );
    expect(keys).toEqual(['src:greenhouse|acme|4001']);
  });

  it('builds the source key', () => {
    expect(sourceKey({ provider: 'lever', tenant: 't', sourceJobId: 'j' })).toBe('src:lever|t|j');
  });
});

describe('sameReliableIdentity', () => {
  it.each<[string, DuplicateCandidate, DuplicateCandidate, boolean]>([
    [
      'the same source triple',
      posting(),
      posting({ title: 'Renamed', originalUrl: 'https://x.example/1', applyUrl: null }),
      true,
    ],
    [
      'the same canonical apply URL',
      posting(),
      elsewhere({ applyUrl: 'https://boards.greenhouse.io/acme/jobs/4001/?utm_source=x' }),
      true,
    ],
    [
      'apply URL equal to the other original URL',
      posting({ applyUrl: 'https://jobs.lever.co/acme-networks/a1b2' }),
      elsewhere(),
      true,
    ],
    [
      'the same requisition at the same company',
      posting({ requisitionId: 'R-9' }),
      elsewhere({ requisitionId: 'r-9', company: 'ACME Networks LLC' }),
      true,
    ],
    [
      'the same requisition number at another company',
      posting({ requisitionId: 'R-9' }),
      elsewhere({ requisitionId: 'R-9', company: 'Globex Systems' }),
      false,
    ],
    ['same title and company only', posting(), elsewhere(), false],
    [
      'another job id on the same board',
      posting(),
      posting({
        sourceJobId: '4002',
        originalUrl: 'https://boards.greenhouse.io/acme/jobs/4002',
        applyUrl: null,
      }),
      false,
    ],
    [
      'the same job id on another tenant',
      posting(),
      posting({
        tenant: 'globex',
        originalUrl: 'https://boards.greenhouse.io/globex/jobs/4001',
        applyUrl: null,
      }),
      false,
    ],
  ])('%s -> %j', (_name, a, b, expected) => {
    expect(sameReliableIdentity(a, b)).toBe(expected);
    expect(sameReliableIdentity(b, a)).toBe(expected);
  });
});

describe('probableDuplicate', () => {
  it.each<[string, DuplicateCandidate, DuplicateCandidate]>([
    ['the same vacancy on two boards', posting(), elsewhere()],
    [
      'seniority and legal form differ',
      posting({ title: 'Senior Network Engineer' }),
      elsewhere({ company: 'Acme Networks LLC' }),
    ],
    ['one side without a location', posting(), elsewhere({ locationText: null })],
    ['country-level location on one side', posting(), elsewhere({ locationText: 'United Arab Emirates' })],
    [
      'city alias',
      posting({ locationText: 'Bangalore' }),
      elsewhere({ locationText: 'Bengaluru, Karnataka, India' }),
    ],
    [
      'one of several listed places',
      posting({ locationText: 'Dubai / Abu Dhabi' }),
      elsewhere({ locationText: 'Abu Dhabi, UAE' }),
    ],
    [
      'both remote without a place',
      posting({ locationText: 'Remote' }),
      elsewhere({ locationText: 'Fully remote' }),
    ],
    [
      'close titles in one role family',
      posting({ title: 'IT Support Engineer' }),
      elsewhere({ title: 'IT Support Specialist' }),
    ],
    ['one side with a requisition id', posting({ requisitionId: 'R-1' }), elsewhere()],
    [
      'a manual import of a listed job',
      posting(),
      elsewhere({
        provider: 'manual',
        tenant: 'user',
        sourceJobId: 'm1',
        originalUrl: 'https://careers.acme.example/jobs/network-engineer',
        applyUrl: null,
      }),
    ],
    [
      'reliably identical postings',
      posting(),
      posting({ title: 'Completely Different Title', company: 'Other' }),
    ],
  ])('true: %s', (_name, a, b) => {
    expect(probableDuplicate(a, b)).toBe(true);
    expect(probableDuplicate(b, a)).toBe(true);
  });

  it.each<[string, DuplicateCandidate, DuplicateCandidate]>([
    ['another company', posting(), elsewhere({ company: 'Globex Systems' })],
    ['a similar company name', posting(), elsewhere({ company: 'Acme Network Services' })],
    ['a different job', posting(), elsewhere({ title: 'Software Engineer' })],
    [
      'same family but distant wording',
      posting({ title: 'IT Support Engineer' }),
      elsewhere({ title: 'Helpdesk Technician' }),
    ],
    ['another city', posting(), elsewhere({ locationText: 'Abu Dhabi, UAE' })],
    ['another country', posting(), elsewhere({ locationText: 'Bengaluru, India' })],
    ['remote against a city', posting({ locationText: 'Remote' }), elsewhere()],
    ['conflicting requisition ids', posting({ requisitionId: 'R-1' }), elsewhere({ requisitionId: 'R-2' })],
    [
      'two job ids on one board',
      posting(),
      posting({
        sourceJobId: '4002',
        originalUrl: 'https://boards.greenhouse.io/acme/jobs/4002',
        applyUrl: null,
      }),
    ],
    ['empty company names', posting({ company: '!!!' }), elsewhere({ company: '???' })],
  ])('false: %s', (_name, a, b) => {
    expect(probableDuplicate(a, b)).toBe(false);
    expect(probableDuplicate(b, a)).toBe(false);
  });
});

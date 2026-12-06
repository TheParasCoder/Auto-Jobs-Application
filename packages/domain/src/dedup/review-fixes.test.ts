// Regression tests for the independent review of this package (findings 4 and 5): pairs that were
// auto-merged although they are different vacancies.
import { describe, expect, it } from 'vitest';

import type { DuplicateCandidate } from './index';
import {
  differentPostsOnSameBoard,
  probableDuplicate,
  reliableIdentityKeys,
  sameReliableIdentity,
} from './index';

function greenhouse(overrides: Partial<DuplicateCandidate> = {}): DuplicateCandidate {
  return {
    provider: 'greenhouse',
    tenant: 'acme',
    sourceJobId: '1',
    company: 'Acme Networks',
    requisitionId: null,
    originalUrl: 'https://boards.greenhouse.io/acme/jobs/1',
    applyUrl: null,
    title: 'Network Engineer',
    locationText: 'Dubai, UAE',
    ...overrides,
  };
}

function lever(overrides: Partial<DuplicateCandidate> = {}): DuplicateCandidate {
  return {
    provider: 'lever',
    tenant: 'acme',
    sourceJobId: 'x',
    company: 'Acme Networks',
    requisitionId: null,
    originalUrl: 'https://jobs.lever.co/acme/x',
    applyUrl: null,
    title: 'HR Manager',
    locationText: 'Dubai, UAE',
    ...overrides,
  };
}

const urlKeys = (posting: DuplicateCandidate): string[] =>
  reliableIdentityKeys(posting).filter((key) => key.startsWith('url:'));

describe('two posts on one board are two vacancies', () => {
  const dubai = greenhouse({ requisitionId: 'R-7' });
  const abuDhabi = greenhouse({
    sourceJobId: '2',
    requisitionId: 'R-7',
    originalUrl: 'https://boards.greenhouse.io/acme/jobs/2',
    locationText: 'Abu Dhabi, UAE',
  });

  it('a shared requisition id does not merge them (one requisition posted per location)', () => {
    expect(differentPostsOnSameBoard(dubai, abuDhabi)).toBe(true);
    expect(sameReliableIdentity(dubai, abuDhabi)).toBe(false);
    expect(sameReliableIdentity(abuDhabi, dubai)).toBe(false);
    expect(probableDuplicate(dubai, abuDhabi)).toBe(false);
  });

  it('a shared apply link does not merge them either', () => {
    const apply = 'https://careers.acme.example/apply/network-engineer-2291';
    const first = greenhouse({ applyUrl: apply });
    const second = greenhouse({
      sourceJobId: '2',
      originalUrl: 'https://boards.greenhouse.io/acme/jobs/2',
      applyUrl: apply,
    });
    expect(sameReliableIdentity(first, second)).toBe(false);
  });

  it('the same post seen twice, and the same requisition on another source, still merge', () => {
    expect(differentPostsOnSameBoard(dubai, { ...dubai })).toBe(false);
    expect(sameReliableIdentity(dubai, greenhouse({ requisitionId: 'R-7', title: 'Renamed' }))).toBe(true);
    const elsewhere = lever({ requisitionId: 'r-7', title: 'Network Engineer' });
    expect(differentPostsOnSameBoard(dubai, elsewhere)).toBe(false);
    expect(sameReliableIdentity(dubai, elsewhere)).toBe(true);
    // Another tenant of the same provider is another board.
    expect(differentPostsOnSameBoard(dubai, greenhouse({ tenant: 'globex', sourceJobId: '2' }))).toBe(false);
  });
});

describe('a link is an identity only when its canonical form still names the vacancy', () => {
  it.each<[string, string, string]>([
    [
      'the vacancy is selected by a `ref` parameter on an employer site',
      'https://careers.acme.example/apply?ref=NET-1',
      'https://careers.acme.example/apply?ref=HR-9',
    ],
    [
      'the vacancy is selected by a `source` parameter on an employer site',
      'https://careers.acme.example/job?source=NET-1&id=7',
      'https://careers.acme.example/job?source=HR-9&id=7',
    ],
    [
      'a hash-routed careers site',
      'https://acme.example/careers#/job/123',
      'https://acme.example/careers#/job/456',
    ],
    [
      'a hash-bang route',
      'https://acme.example/careers/open#!/job/123',
      'https://acme.example/careers/open#!/job/456',
    ],
    [
      'one generic apply page for every job',
      'https://careers.acme.example/apply',
      'https://careers.acme.example/apply',
    ],
    [
      'the careers section itself',
      'https://www.acme.example/en/careers/jobs/',
      'https://www.acme.example/en/careers/jobs',
    ],
  ])('no auto-merge when %s', (_name, firstApply, secondApply) => {
    const network = greenhouse({ applyUrl: firstApply });
    const hr = lever({ applyUrl: secondApply });
    expect(urlKeys(network)).toEqual(['url:https://boards.greenhouse.io/acme/jobs/1']);
    expect(urlKeys(hr)).toEqual(['url:https://jobs.lever.co/acme/x']);
    expect(sameReliableIdentity(network, hr)).toBe(false);
    // Different titles: not even a probable duplicate. The decision stays with the candidate.
    expect(probableDuplicate(network, hr)).toBe(false);
  });

  it('still merges on a link that names the vacancy, tracking parameters aside', () => {
    const apply = 'https://jobs.lever.co/globexsystems/7a1c2e54-3b6d-4f80-9a21-5c0e8d7f1a03/apply';
    const viaLever = lever({ applyUrl: apply });
    const viaAshby: DuplicateCandidate = {
      ...lever({ applyUrl: `${apply}?utm_source=ashby` }),
      provider: 'ashby',
      sourceJobId: 'y',
      originalUrl: 'https://jobs.ashbyhq.com/acme/y',
    };
    expect(sameReliableIdentity(viaLever, viaAshby)).toBe(true);
    // On a hosted board `source` and `ref` really are tracking: the id is in the path.
    expect(
      sameReliableIdentity(lever({ applyUrl: `${apply}?source=LinkedIn` }), {
        ...viaAshby,
        applyUrl: `${apply}?ref=newsletter`,
      }),
    ).toBe(true);
    // An employer page with the id in the path or in a kept parameter is an identity too.
    expect(
      urlKeys(greenhouse({ applyUrl: 'https://careers.acme.example/jobs/network-engineer-2291' })),
    ).toContain('url:https://careers.acme.example/jobs/network-engineer-2291');
    expect(urlKeys(greenhouse({ applyUrl: 'https://careers.acme.example/apply?gh_jid=4001' }))).toContain(
      'url:https://careers.acme.example/apply?gh_jid=4001',
    );
    // An ordinary in-page anchor does not carry the identity.
    expect(urlKeys(greenhouse({ applyUrl: 'https://careers.acme.example/jobs/2291#apply' }))).toContain(
      'url:https://careers.acme.example/jobs/2291',
    );
  });
});

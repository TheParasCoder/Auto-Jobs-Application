// Regression tests for the independent review of this package (findings 9, 10 and 12).
import type { AnswerRecord, MatchResult, Money, Preferences } from '@jaa/contracts';
import { MatchResultSchema } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import { answer, ashaAnswers, ashaPreferences, ashaProfile, NOW } from '../profile/test-data';

import type { MatchJob } from './index';
import { RELOCATION_LOCATION_SCORE, scoreJob } from './index';

const JOB: MatchJob = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'IT Support Engineer',
  company: 'Acme Networks',
  locationText: 'Dubai, UAE',
  workMode: 'onsite',
  descriptionText: 'Microsoft 365 and Active Directory for a 300-person office.',
  compensation: null,
};

function prefs(
  overrides: Partial<Preferences> = {},
  rules: Partial<Preferences['hardRules']> = {},
): Preferences {
  const base = ashaPreferences(overrides);
  return { ...base, hardRules: { ...base.hardRules, ...rules } };
}

function score(job: Partial<MatchJob>, answers: AnswerRecord[], preferences: Preferences): MatchResult {
  const result = scoreJob({ ...JOB, ...job }, { profile: ashaProfile(), answers }, preferences, NOW);
  expect(MatchResultSchema.safeParse(result).success).toBe(true);
  return result;
}

function withoutKey(key: AnswerRecord['key'], ...records: AnswerRecord[]): AnswerRecord[] {
  return [...ashaAnswers().filter((r) => r.key !== key), ...records];
}

describe('relocation: the most specific answer for the place decides', () => {
  const hard = prefs({}, { locationRequired: true });
  const yes = { answer: 'yes', conditions: null } as const;
  const no = { answer: 'no', conditions: null } as const;

  it('a city-level "no" is not overridden by a country-level "yes"', () => {
    const answers = withoutKey(
      'relocation',
      answer('relocation', { country: 'AE' }, yes),
      answer('relocation', { country: 'AE', city: 'Sharjah' }, no),
    );
    const sharjah = score({ locationText: 'Sharjah, UAE' }, answers, hard);
    expect(sharjah.signals.location.score).toBe(0);
    expect(sharjah.classification).toBe('excluded');
    // Another city of the approved country is still a relocation destination.
    const abuDhabi = score({ locationText: 'Abu Dhabi, UAE' }, answers, hard);
    expect(abuDhabi.signals.location.score).toBe(RELOCATION_LOCATION_SCORE);
    expect(abuDhabi.classification).not.toBe('excluded');
  });

  it('a city-level "yes" stands although the country was declined in general', () => {
    const answers = withoutKey(
      'relocation',
      answer('relocation', { country: 'AE' }, no),
      answer('relocation', { country: 'AE', city: 'Abu Dhabi' }, yes),
    );
    expect(score({ locationText: 'Abu Dhabi, UAE' }, answers, hard).signals.location.score).toBe(
      RELOCATION_LOCATION_SCORE,
    );
    expect(score({ locationText: 'Sharjah, UAE' }, answers, hard).signals.location.score).toBe(0);
  });

  it('matches the city through its aliases and reads the parsed fields of the job', () => {
    const answers = withoutKey(
      'relocation',
      answer('relocation', { country: 'IN' }, yes),
      answer('relocation', { country: 'IN', city: 'Bangalore' }, no),
      answer('work_authorization', { country: 'IN' }, { answer: 'yes', detail: null }),
    );
    const job = { locationText: 'Bengaluru', city: 'Bengaluru', country: 'IN' };
    expect(score(job, answers, hard).signals.location.score).toBe(0);
    expect(score({ locationText: 'Pune, India' }, answers, hard).signals.location.score).toBe(
      RELOCATION_LOCATION_SCORE,
    );
  });

  it('a posting that names only the country follows the country answer, else any approved city', () => {
    const cityOnly = withoutKey(
      'relocation',
      answer('relocation', { country: 'AE', city: 'Abu Dhabi' }, yes),
    );
    const noTargets = prefs({ locations: [{ city: 'Mumbai', country: 'IN' }] });
    expect(score({ locationText: 'United Arab Emirates' }, cityOnly, noTargets).signals.location.score).toBe(
      RELOCATION_LOCATION_SCORE,
    );
    const countryNo = [...cityOnly, answer('relocation', { country: 'AE' }, no)];
    expect(score({ locationText: 'United Arab Emirates' }, countryNo, noTargets).signals.location.score).toBe(
      0,
    );
  });
});

describe('hard pay rule: only like amounts exclude', () => {
  const hard = prefs({}, { compensationMinimum: true });
  const posted = { compensation: { min: 16_000, max: 17_000, currency: 'AED', period: 'month' } } as const;
  const expected = (money: Partial<Money>, scope: { country?: string } = { country: 'AE' }): AnswerRecord[] =>
    withoutKey(
      'compensation.expected',
      answer('compensation.expected', scope, {
        money: {
          type: 'amount',
          amount: 18_000,
          currency: 'AED',
          period: 'month',
          basis: 'gross',
          component: 'base',
          ...money,
        } as Money,
        allowPeriodConversion: false,
      }),
    );

  it('excludes when a gross base expectation for this market is not reached', () => {
    const result = score(posted, expected({}), hard);
    expect(result.classification).toBe('excluded');
    expect(result.dealBreakers).toHaveLength(1);
    expect(score(posted, expected({}, {}), hard).classification).toBe('excluded');
  });

  it.each<[string, AnswerRecord[]]>([
    ['a total-compensation expectation', expected({ component: 'total' })],
    ['a net expectation', expected({ basis: 'net' })],
    ['an expectation saved for another market in the same currency', expected({}, { country: 'SA' })],
  ])('sends the job to review instead of excluding it on %s', (_name, answers) => {
    const result = score(posted, answers, hard);
    expect(result.classification).toBe('needs_review');
    expect(result.dealBreakers).toEqual([]);
    expect(result.missingRequirements.some((line) => line.includes('Pay is a hard rule'))).toBe(true);
    // The ranking signal still says the posted pay looks lower.
    expect(result.signals.compensation.score).toBe(0);
  });

  it('does not ask for review when such an expectation is reached', () => {
    const result = score(
      { compensation: { min: 19_000, max: 21_000, currency: 'AED', period: 'month' } },
      expected({ component: 'total' }),
      hard,
    );
    expect(result.classification).toBe('ready');
  });
});

describe('exclude keywords also match the plural of their last word', () => {
  const excluding = (...excludeKeywords: string[]): Preferences => prefs({}, { excludeKeywords });
  const describing = (descriptionText: string): Partial<MatchJob> => ({ descriptionText });

  it.each<[string, string]>([
    ['night shift', 'Rotating night shifts.'],
    ['night shift', 'This is a night shift role.'],
    ['agency', 'We work with several agencies.'],
    ['commission', 'Pay includes commissions.'],
    ['Night-Shift', 'Some NIGHT SHIFTS are expected'],
  ])('"%s" excludes "%s"', (keyword, text) => {
    const result = score(describing(text), ashaAnswers(), excluding(keyword));
    expect(result.classification).toBe('excluded');
    expect(result.dealBreakers[0]).toContain(keyword);
  });

  it.each<[string, string]>([
    ['intern', 'An internal role with international travel.'],
    ['port', 'IT support for the office.'],
    ['shift', 'Shifting priorities are normal here.'],
    ['night shift', 'One night, shift patterns may change.'.replace(',', ' and day')],
  ])('"%s" does not exclude "%s"', (keyword, text) => {
    expect(score(describing(text), ashaAnswers(), excluding(keyword)).classification).not.toBe('excluded');
  });
});

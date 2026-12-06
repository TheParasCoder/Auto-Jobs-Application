import type { QuestionnaireStatus } from '@jaa/contracts';
import { DEFAULT_PREFERENCES, QuestionnaireStatusSchema } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import {
  canonicalScope,
  describeAnswer,
  findActiveAnswer,
  findAnswer,
  findCompensationAnswer,
  findRelocationAnswer,
  isAnswerExpired,
  missingScopeFields,
  normalizeScope,
  scopesEqual,
} from '../answers';
import { AED_MONTHLY, answer, ashaAnswers, ashaPreferences, ashaProfile, NOW } from '../profile/test-data';

import { missingQuestionnaireItems, questionnaireStatus } from './index';

function itemOf(status: QuestionnaireStatus, id: string): QuestionnaireStatus['items'][number] {
  const found = status.items.find((i) => i.id === id);
  if (found === undefined) throw new Error(`no questionnaire item ${id}`);
  return found;
}

describe('questionnaireStatus', () => {
  it('is incomplete before anything is answered: nothing is pre-answered', () => {
    const status = questionnaireStatus(null, DEFAULT_PREFERENCES, [], NOW);
    expect(status.complete).toBe(false);
    expect(status.items.filter((i) => i.satisfied)).toEqual([]);
    expect(missingQuestionnaireItems(status)).toEqual([
      'target_titles',
      'target_locations',
      'work_modes',
      'employment_types',
      'relocation',
      'experience_total',
      'compensation_expected',
      'notice_period',
      'earliest_start',
    ]);
    expect(QuestionnaireStatusSchema.safeParse(status).success).toBe(true);
  });

  it('is complete for a candidate who answered everything, with current pay withheld', () => {
    const status = questionnaireStatus(ashaProfile(), ashaPreferences(), ashaAnswers(), NOW);
    expect(status.complete).toBe(true);
    expect(status.items.map((i) => i.id)).toEqual([
      'target_titles',
      'target_locations',
      'work_modes',
      'employment_types',
      'relocation',
      'relocation:AE:Dubai',
      'experience_total',
      'compensation_expected',
      'compensation_current',
      'notice_period',
      'earliest_start',
      'work_authorization:AE',
      'sponsorship_required:AE',
    ]);
    expect(itemOf(status, 'compensation_current')).toEqual({
      id: 'compensation_current',
      required: false,
      satisfied: true,
      state: 'prefer_not_to_say',
    });
  });

  it('never requires current compensation', () => {
    const answers = ashaAnswers().filter((r) => r.key !== 'compensation.current');
    const status = questionnaireStatus(ashaProfile(), ashaPreferences(), answers, NOW);
    expect(itemOf(status, 'compensation_current')).toMatchObject({
      required: false,
      satisfied: false,
      state: 'missing',
    });
    expect(status.complete).toBe(true);
  });

  it('accepts "use CV suggestions" instead of explicit titles only when the CV yields suggestions', () => {
    const suggested = ashaPreferences({ targetTitles: [], useSuggestedTitles: true });
    expect(
      itemOf(questionnaireStatus(ashaProfile(), suggested, ashaAnswers(), NOW), 'target_titles').satisfied,
    ).toBe(true);
    expect(itemOf(questionnaireStatus(null, suggested, ashaAnswers(), NOW), 'target_titles').satisfied).toBe(
      false,
    );
    const off = ashaPreferences({ targetTitles: [], useSuggestedTitles: false });
    expect(
      itemOf(questionnaireStatus(ashaProfile(), off, ashaAnswers(), NOW), 'target_titles').satisfied,
    ).toBe(false);
  });

  it('asks about relocation per listed destination, not for where the candidate already lives', () => {
    const preferences = ashaPreferences({
      locations: [
        { city: 'Dubai', country: 'AE' },
        { city: 'Abu Dhabi', country: 'AE' },
        { city: 'Bangalore', country: 'IN' },
      ],
    });
    const status = questionnaireStatus(ashaProfile(), preferences, ashaAnswers(), NOW);
    expect(itemOf(status, 'relocation:AE:Dubai').satisfied).toBe(true);
    expect(itemOf(status, 'relocation:AE:Abu Dhabi')).toMatchObject({ required: true, satisfied: false });
    expect(status.items.some((i) => i.id.startsWith('relocation:IN'))).toBe(false);
    // Each target country needs its own authorization and sponsorship answer.
    expect(missingQuestionnaireItems(status)).toEqual([
      'relocation:AE:Abu Dhabi',
      'work_authorization:IN',
      'sponsorship_required:IN',
    ]);
    expect(status.complete).toBe(false);

    // A country-level "no" settles every city in that country; a country-level "yes" settles none.
    const declined = [
      ...ashaAnswers(),
      answer('relocation', { country: 'AE' }, { answer: 'no', conditions: null }),
    ];
    expect(
      itemOf(questionnaireStatus(ashaProfile(), preferences, declined, NOW), 'relocation:AE:Abu Dhabi')
        .satisfied,
    ).toBe(true);
    const general = [
      ...ashaAnswers(),
      answer('relocation', { country: 'AE' }, { answer: 'yes', conditions: null }),
    ];
    expect(
      itemOf(questionnaireStatus(ashaProfile(), preferences, general, NOW), 'relocation:AE:Abu Dhabi')
        .satisfied,
    ).toBe(false);
  });

  it('does not require destination answers from a candidate who is not willing to relocate', () => {
    const status = questionnaireStatus(
      ashaProfile(),
      ashaPreferences({ relocation: { willing: 'no' } }),
      ashaAnswers().filter((r) => r.key !== 'relocation'),
      NOW,
    );
    expect(itemOf(status, 'relocation:AE:Dubai')).toMatchObject({ required: false, satisfied: false });
    expect(status.complete).toBe(true);
    const undecided = questionnaireStatus(
      ashaProfile(),
      ashaPreferences({ relocation: { willing: 'unknown' } }),
      ashaAnswers(),
      NOW,
    );
    expect(itemOf(undecided, 'relocation')).toMatchObject({ satisfied: false, state: 'missing' });
  });

  it('counts "not sure" and "prefer not to say" records as answered items, and expired records as missing', () => {
    const answers = [
      ...ashaAnswers().filter(
        (r) => r.key !== 'notice_period' && r.key !== 'experience.total' && r.key !== 'earliest_start',
      ),
      answer('notice_period', {}, null, { state: 'unknown' }),
      answer('experience.total', {}, null),
      answer('earliest_start', {}, { date: '2027-01-01' }, { expiresAt: '2026-12-01T00:00:00.000Z' }),
    ];
    const status = questionnaireStatus(ashaProfile(), ashaPreferences(), answers, NOW);
    expect(itemOf(status, 'notice_period')).toMatchObject({ satisfied: true, state: 'unknown' });
    expect(itemOf(status, 'experience_total')).toMatchObject({ satisfied: true, state: 'prefer_not_to_say' });
    expect(itemOf(status, 'earliest_start')).toMatchObject({ satisfied: false, state: 'missing' });
    expect(missingQuestionnaireItems(status)).toEqual(['earliest_start']);
  });

  it("needs expected compensation for the default market: another market's answer does not count", () => {
    const other = [
      ...ashaAnswers().filter((r) => r.key !== 'compensation.expected'),
      answer(
        'compensation.expected',
        { country: 'IN' },
        { money: { ...AED_MONTHLY, currency: 'INR' }, allowPeriodConversion: false },
      ),
    ];
    expect(
      itemOf(questionnaireStatus(ashaProfile(), ashaPreferences(), other, NOW), 'compensation_expected')
        .satisfied,
    ).toBe(false);
    const general = [
      ...ashaAnswers().filter((r) => r.key !== 'compensation.expected'),
      answer('compensation.expected', {}, { money: AED_MONTHLY, allowPeriodConversion: false }),
    ];
    expect(
      itemOf(questionnaireStatus(ashaProfile(), ashaPreferences(), general, NOW), 'compensation_expected')
        .satisfied,
    ).toBe(true);
  });
});

describe('answer scope and lookup', () => {
  it('builds a canonical scope that ignores case, spacing, city aliases and irrelevant fields', () => {
    expect(canonicalScope('notice_period', {})).toBe('notice_period');
    expect(canonicalScope('relocation', { country: 'ae', city: ' Dubai ' })).toBe(
      canonicalScope('relocation', { city: 'DUBAI', country: 'AE' }),
    );
    expect(
      scopesEqual('relocation', { country: 'IN', city: 'Bangalore' }, { country: 'IN', city: 'Bengaluru' }),
    ).toBe(true);
    expect(scopesEqual('relocation', { country: 'AE', city: 'Dubai' }, { country: 'AE' })).toBe(false);
    expect(
      scopesEqual('relocation', { country: 'AE', city: 'Dubai' }, { country: 'AE', city: 'Abu Dhabi' }),
    ).toBe(false);
    expect(canonicalScope('experience.skill', { skillId: 'Fortinet' })).toBe(
      'experience.skill|skillId=fortinet',
    );
    // A field the key does not use never changes the scope.
    expect(normalizeScope('notice_period', { country: 'AE' })).toEqual({});
    expect(canonicalScope('experience.skill', { skillId: 'fortinet' })).not.toBe(
      canonicalScope('experience.skill', { skillId: 'cisco' }),
    );
    expect(canonicalScope('relocation', { country: 'AE' })).not.toBe(
      canonicalScope('work_authorization', { country: 'AE' }),
    );
    expect(missingScopeFields('relocation', { city: 'Dubai' })).toEqual(['country']);
    expect(missingScopeFields('experience.skill', { skillId: 'fortinet' })).toEqual([]);
  });

  it('finds the record for exactly one scope and treats an expired one as inactive', () => {
    const answers = ashaAnswers();
    expect(findAnswer(answers, 'experience.skill', { skillId: 'fortinet' })?.value).toEqual({ months: 30 });
    expect(findAnswer(answers, 'experience.skill', { skillId: 'crestron' })).toBeNull();
    expect(findAnswer(answers, 'relocation', { country: 'AE' })).toBeNull();
    const expiring = answer('notice_period', {}, { days: 60 }, { expiresAt: '2026-12-06T09:00:00.000Z' });
    expect(isAnswerExpired(expiring, NOW)).toBe(true);
    expect(isAnswerExpired(expiring, new Date('2026-12-06T08:59:59.999Z'))).toBe(false);
    expect(isAnswerExpired({ expiresAt: null }, NOW)).toBe(false);
    expect(isAnswerExpired({ expiresAt: 'garbage' }, NOW)).toBe(true);
    expect(findActiveAnswer([expiring], 'notice_period', {}, NOW)).toBeNull();
    expect(findAnswer([expiring], 'notice_period', {})).toBe(expiring);
    expect(findActiveAnswer(answers, 'notice_period', {}, NOW)?.value).toEqual({ days: 30 });
  });

  it('prefers the most recently approved record if two share a scope, whatever their order', () => {
    const older = answer('notice_period', {}, { days: 30 }, { approvedAt: '2026-10-01T00:00:00.000Z' });
    const newer = answer('notice_period', {}, { days: 60 }, { approvedAt: '2026-11-01T00:00:00.000Z' });
    expect(findAnswer([older, newer], 'notice_period', {})).toBe(newer);
    expect(findAnswer([newer, older], 'notice_period', {})).toBe(newer);
  });

  it('relocation: a city needs its own record unless the whole country was declined', () => {
    const answers = ashaAnswers();
    expect(findRelocationAnswer(answers, { country: 'AE', city: 'Dubai' })?.value?.answer).toBe('yes');
    expect(findRelocationAnswer(answers, { country: 'AE', city: 'Sharjah' })).toBeNull();
    expect(findRelocationAnswer(answers, { country: 'AE' })).toBeNull();
    const countryYes = [answer('relocation', { country: 'AE' }, { answer: 'yes', conditions: null })];
    expect(findRelocationAnswer(countryYes, { country: 'AE', city: 'Dubai' })).toBeNull();
    expect(findRelocationAnswer(countryYes, { country: 'AE', city: null })?.value?.answer).toBe('yes');
    const countryNo = [answer('relocation', { country: 'AE' }, { answer: 'no', conditions: null })];
    expect(findRelocationAnswer(countryNo, { country: 'AE', city: 'Dubai' })?.value?.answer).toBe('no');
  });

  it('compensation: the market record, then the general one, then another market flagged as such', () => {
    const answers = ashaAnswers();
    expect(findCompensationAnswer(answers, 'compensation.expected', { country: 'AE' })).toMatchObject({
      marketMatches: true,
    });
    expect(
      findCompensationAnswer(answers, 'compensation.expected', { country: 'IN', currency: 'INR' }),
    ).toMatchObject({ marketMatches: false });
    expect(findCompensationAnswer(answers, 'compensation.expected', { country: null })).toMatchObject({
      marketMatches: false,
    });
    expect(findCompensationAnswer(answers, 'compensation.current', { country: 'IN' })).toMatchObject({
      marketMatches: true,
    });
    expect(findCompensationAnswer([], 'compensation.expected', { country: 'AE' })).toBeNull();
  });

  it('describes answers for display without inventing withheld values', () => {
    const byKey = new Map(ashaAnswers().map((r) => [r.key, describeAnswer(r)]));
    expect(byKey.get('relocation')).toEqual({
      label: 'Relocation: Dubai, United Arab Emirates',
      display: 'Yes',
    });
    expect(byKey.get('compensation.expected')).toEqual({
      label: 'Expected compensation (United Arab Emirates)',
      display: 'AED 15,000 per month (gross, base pay)',
    });
    expect(byKey.get('compensation.current')).toEqual({
      label: 'Current compensation',
      display: 'Prefer not to say',
    });
    expect(byKey.get('notice_period')?.display).toBe('30 days');
    expect(byKey.get('earliest_start')?.display).toBe('After the notice period');
    expect(byKey.get('experience.total')?.display).toBe('6 years 6 months');
    expect(byKey.get('experience.skill')).toEqual({
      label: 'Experience: Fortinet',
      display: '2.5 years (30 months)',
    });
    expect(byKey.get('sponsorship_required')).toEqual({
      label: 'Sponsorship required (United Arab Emirates)',
      display: 'Yes',
    });
    expect(describeAnswer(answer('notice_period', {}, null, { state: 'unknown' })).display).toBe('Not sure');
    expect(
      describeAnswer(
        answer('relocation', { country: 'AE' }, { answer: 'conditional', conditions: 'Housing provided' }),
      ).display,
    ).toBe('Depends: Housing provided');
  });
});

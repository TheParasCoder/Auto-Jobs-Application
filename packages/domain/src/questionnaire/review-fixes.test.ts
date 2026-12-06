// Regression tests for the independent review of this package (finding 13): questionnaire item
// ids that broke the response schema or split one place into several items, and an expected-pay
// record in a currency the default market cannot use.
import type { AnswerRecord, Money } from '@jaa/contracts';
import { QuestionnaireStatusSchema } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import { findAnswer } from '../answers';
import { answer, ashaAnswers, ashaPreferences, ashaProfile, NOW } from '../profile/test-data';

import { missingQuestionnaireItems, questionnaireStatus } from './index';

const relocationIds = (ids: readonly string[]): string[] => ids.filter((id) => id.startsWith('relocation:'));

describe('relocation item ids', () => {
  it('stay within the id length of the contract for the longest city a preference may hold', () => {
    const city = `${'Llanfairpwllgwyngyll '.repeat(6)}`.slice(0, 120);
    const preferences = ashaPreferences({ locations: [{ city, country: 'GB' }] });
    const status = questionnaireStatus(ashaProfile(), preferences, ashaAnswers(), NOW);
    expect(QuestionnaireStatusSchema.safeParse(status).success).toBe(true);
    const [id] = relocationIds(status.items.map((i) => i.id));
    expect(id?.length).toBeLessThanOrEqual(128);
    expect(id?.startsWith('relocation:GB:Llanfairpwllgwyngyll')).toBe(true);
  });

  it('are one per place, however the target spells it', () => {
    const preferences = ashaPreferences({
      locations: [
        { city: 'dubai', country: 'AE' },
        { city: 'Dubai ', country: 'AE' },
        { city: 'DUBAI', country: 'AE' },
        { city: '  abu   dhabi', country: 'AE' },
        { city: 'Abu Dhabi', country: 'AE' },
        { city: 'Al Quoz', country: 'AE' },
        { city: 'al quoz', country: 'AE' },
      ],
    });
    const status = questionnaireStatus(ashaProfile(), preferences, ashaAnswers(), NOW);
    expect(relocationIds(status.items.map((i) => i.id))).toEqual([
      'relocation:AE:Dubai',
      'relocation:AE:Abu Dhabi',
      'relocation:AE:Al Quoz',
    ]);
    // The saved Dubai answer satisfies the item whatever the spelling in the preferences.
    expect(status.items.find((i) => i.id === 'relocation:AE:Dubai')?.satisfied).toBe(true);
    expect(new Set(status.items.map((i) => i.id)).size).toBe(status.items.length);
  });

  it('keep a country-only target and a blank city as the country item', () => {
    const preferences = ashaPreferences({
      locations: [
        { city: null, country: 'SA' },
        { city: '   ', country: 'SA' },
      ],
    });
    const status = questionnaireStatus(ashaProfile(), preferences, ashaAnswers(), NOW);
    expect(relocationIds(status.items.map((i) => i.id))).toEqual(['relocation:SA']);
  });
});

describe('expected compensation must be usable in the default market', () => {
  const inr: Money = {
    type: 'amount',
    amount: 1_800_000,
    currency: 'INR',
    period: 'year',
    basis: 'gross',
    component: 'total',
  };
  const only = (...records: AnswerRecord[]): AnswerRecord[] => [
    ...ashaAnswers().filter((r) => r.key !== 'compensation.expected'),
    ...records,
  ];
  const general = answer('compensation.expected', {}, { money: inr, allowPeriodConversion: false });

  it('an unscoped figure in another currency does not complete the item', () => {
    const status = questionnaireStatus(ashaProfile(), ashaPreferences(), only(general), NOW);
    expect(missingQuestionnaireItems(status)).toEqual(['compensation_expected']);
    expect(status.complete).toBe(false);
  });

  it('the same figure completes it when the market has no currency or that currency', () => {
    for (const market of [
      { country: 'AE', currency: null },
      { country: 'IN', currency: 'INR' },
      { country: null, currency: null },
    ]) {
      const status = questionnaireStatus(ashaProfile(), ashaPreferences({ market }), only(general), NOW);
      expect(missingQuestionnaireItems(status)).not.toContain('compensation_expected');
    }
  });

  it('falls back from a market record in the wrong currency to a general one in the right currency', () => {
    const aed: Money = { ...inr, amount: 15_000, currency: 'AED', period: 'month', component: 'base' };
    const records = only(
      answer('compensation.expected', { country: 'AE' }, { money: inr, allowPeriodConversion: false }),
      answer('compensation.expected', {}, { money: aed, allowPeriodConversion: false }),
    );
    expect(questionnaireStatus(ashaProfile(), ashaPreferences(), records, NOW).complete).toBe(true);
  });

  it('a withheld or "not sure" record still counts, as before', () => {
    const withheld = only(answer('compensation.expected', { country: 'AE' }, null));
    const status = questionnaireStatus(ashaProfile(), ashaPreferences(), withheld, NOW);
    expect(status.items.find((i) => i.id === 'compensation_expected')).toMatchObject({
      satisfied: true,
      state: 'prefer_not_to_say',
    });
  });
});

describe('the newest record of a scope is found by time, not by the spelling of the timestamp', () => {
  it('reads "…10:00:00.500Z" as later than "…10:00:00Z"', () => {
    const earlier = answer('notice_period', {}, { days: 90 }, { approvedAt: '2026-06-01T10:00:00Z' });
    const later = answer('notice_period', {}, { days: 30 }, { approvedAt: '2026-06-01T10:00:00.500Z' });
    for (const records of [
      [earlier, later],
      [later, earlier],
    ]) {
      expect(findAnswer(records, 'notice_period', {})?.value).toEqual({ days: 30 });
    }
  });
});

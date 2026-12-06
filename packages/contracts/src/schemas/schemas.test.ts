import { describe, expect, expectTypeOf, test } from 'vitest';

import type { AnswerKey, TriState } from '../enums';
import { ANSWER_KEY_SCOPE, ANSWER_KEYS, JOB_KINDS } from '../enums';
import { PAGE_LIMIT_DEFAULT } from '../limits';
import { routes } from '../routes';
import {
  ID,
  LATER,
  NOW,
  sampleAnswers,
  sampleApplicationDetail,
  sampleForm,
  sampleMatch,
  samplePreferences,
  sampleProfile,
  sampleRunPreview,
} from '../testing/samples';
import {
  AccountDeleteBodySchema,
  ANSWER_SCOPE_SCHEMAS,
  ANSWER_VALUE_SCHEMAS,
  AnswerInputSchema,
  AnswerRecordSchema,
  ApplicationDetailSchema,
  ApplicationEventSchema,
  AutoRunPreviewSchema,
  AutoRunStartBodySchema,
  ConsentScopeSchema,
  CountryCodeSchema,
  CurrencyCodeSchema,
  DEFAULT_PREFERENCES,
  DEFAULT_RANKING_WEIGHTS,
  ErrorEnvelopeSchema,
  EventsQuerySchema,
  FormSchemaSchema,
  IsoDateTimeSchema,
  JOB_PAYLOAD_SCHEMAS,
  JobImportManualBodySchema,
  KillSwitchScopeSchema,
  MatchResultSchema,
  MoneySchema,
  PaginationQuerySchema,
  PostingCompensationSchema,
  PreferencesPutBodySchema,
  PreferencesSchema,
  ProfileDataSchema,
  ProfileSaveDraftBodySchema,
  QueueJobSchema,
  RankingWeightsSchema,
  RunEventSchema,
  SearchResultsQuerySchema,
  SubmitResultSchema,
  UuidSchema,
  YearMonthSchema,
} from './index';
import type { AnswerRecord, AnswerRecordOf, AnswerValueOf } from './index';

const money = {
  type: 'amount',
  amount: 15000,
  currency: 'AED',
  period: 'month',
  basis: 'gross',
  component: 'base',
};

describe('primitives', () => {
  test('ids, dates and codes', () => {
    expect(UuidSchema.safeParse(ID.user).success).toBe(true);
    expect(UuidSchema.safeParse('not-a-uuid').success).toBe(false);
    expect(IsoDateTimeSchema.safeParse(NOW).success).toBe(true);
    expect(IsoDateTimeSchema.safeParse('2026-12-06T09:30:00+04:00').success).toBe(false);
    expect(YearMonthSchema.safeParse('2021-01').success).toBe(true);
    expect(YearMonthSchema.safeParse('2021-13').success).toBe(false);
    expect(CountryCodeSchema.safeParse('AE').success).toBe(true);
    expect(CountryCodeSchema.safeParse('ae').success).toBe(false);
    expect(CurrencyCodeSchema.safeParse('INR').success).toBe(true);
  });

  test('pagination coerces strings, applies the default and enforces 1-100', () => {
    expect(PaginationQuerySchema.parse({})).toEqual({ limit: PAGE_LIMIT_DEFAULT });
    expect(PaginationQuerySchema.parse({ limit: '50', cursor: 'abc_-' })).toEqual({
      limit: 50,
      cursor: 'abc_-',
    });
    expect(PaginationQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(PaginationQuerySchema.safeParse({ limit: '' }).success).toBe(false);
    expect(PaginationQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(PaginationQuerySchema.safeParse({ limit: ['1', '2'] }).success).toBe(false);
    expect(PaginationQuerySchema.safeParse({ cursor: 'a+b/c=' }).success).toBe(false);
    expect(EventsQuerySchema.parse({ after: '12' })).toEqual({ after: 12, limit: PAGE_LIMIT_DEFAULT });
    expect(SearchResultsQuerySchema.parse({ classification: 'ready', route: 'all' })).toMatchObject({
      classification: 'ready',
      route: 'all',
    });
    expect(SearchResultsQuerySchema.safeParse({ classification: 'maybe' }).success).toBe(false);
  });

  test('the error envelope accepts only known codes', () => {
    const envelope = { error: { code: 'not_found', message: 'Not found', requestId: 'req-1' } };
    expect(ErrorEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(ErrorEnvelopeSchema.safeParse({ error: { ...envelope.error, code: 'teapot' } }).success).toBe(
      false,
    );
  });
});

describe('profile', () => {
  test('a full ProfileData parses unchanged', () => {
    expect(ProfileDataSchema.parse(sampleProfile)).toEqual(sampleProfile);
  });

  test('unknown keys, long evidence and bad dates are rejected', () => {
    expect(ProfileDataSchema.safeParse({ ...sampleProfile, salary: 1 }).success).toBe(false);
    const role = { ...sampleProfile.roles[0], start: '2021-1' };
    expect(ProfileDataSchema.safeParse({ ...sampleProfile, roles: [role] }).success).toBe(false);
    const headline = {
      ...sampleProfile.headline,
      evidence: [{ text: 'x'.repeat(301), page: null, line: null, cvAssetId: null }],
    };
    expect(ProfileDataSchema.safeParse({ ...sampleProfile, headline }).success).toBe(false);
    const confident = { ...sampleProfile.headline, confidence: 1.2 };
    expect(ProfileDataSchema.safeParse({ ...sampleProfile, headline: confident }).success).toBe(false);
  });

  test('the save-draft body rejects an unknown key', () => {
    const body = { data: sampleProfile, expectedVersion: null };
    expect(ProfileSaveDraftBodySchema.safeParse(body).success).toBe(true);
    expect(ProfileSaveDraftBodySchema.safeParse({ ...body, userId: ID.user }).success).toBe(false);
  });
});

describe('preferences', () => {
  test('defaults are valid and weigh 35/25/20/15/5', () => {
    expect(PreferencesSchema.parse(DEFAULT_PREFERENCES)).toEqual(DEFAULT_PREFERENCES);
    expect(DEFAULT_RANKING_WEIGHTS).toEqual({
      skills: 35,
      title: 25,
      location: 20,
      experience: 15,
      compensation: 5,
    });
    expect(DEFAULT_PREFERENCES.rankingWeights).toEqual(DEFAULT_RANKING_WEIGHTS);
    expect(DEFAULT_PREFERENCES.autoApply).toEqual({ perRunCap: 5, perDayCap: 10 });
    expect(PreferencesSchema.parse(samplePreferences)).toEqual(samplePreferences);
  });

  test('weights must be integers that sum to 100', () => {
    expect(RankingWeightsSchema.safeParse({ ...DEFAULT_RANKING_WEIGHTS, skills: 40 }).success).toBe(false);
    expect(
      RankingWeightsSchema.safeParse({ ...DEFAULT_RANKING_WEIGHTS, skills: 34.5, title: 25.5 }).success,
    ).toBe(false);
    expect(
      RankingWeightsSchema.safeParse({ skills: 100, title: 0, location: 0, experience: 0, compensation: 0 })
        .success,
    ).toBe(true);
    const data = { ...samplePreferences, rankingWeights: { ...DEFAULT_RANKING_WEIGHTS, title: 30 } };
    expect(PreferencesSchema.safeParse(data).success).toBe(false);
  });

  test('bad currency, bad country and unknown body keys are rejected', () => {
    const market = (currency: string) => ({ ...samplePreferences, market: { country: 'AE', currency } });
    expect(PreferencesSchema.safeParse(market('aed')).success).toBe(false);
    expect(PreferencesSchema.safeParse(market('DIRHAM')).success).toBe(false);
    const locations = [{ city: 'Dubai', country: 'UAE' }];
    expect(PreferencesSchema.safeParse({ ...samplePreferences, locations }).success).toBe(false);
    const body = { data: samplePreferences, expectedVersion: 2 };
    expect(PreferencesPutBodySchema.safeParse(body).success).toBe(true);
    expect(PreferencesPutBodySchema.safeParse({ ...body, extra: true }).success).toBe(false);
    const nested = { ...samplePreferences, hardRules: { ...samplePreferences.hardRules, secret: 1 } };
    expect(PreferencesPutBodySchema.safeParse({ ...body, data: nested }).success).toBe(false);
  });
});

describe('answers', () => {
  test('every AnswerRecord variant parses and every key is covered', () => {
    for (const record of sampleAnswers) {
      expect(AnswerRecordSchema.parse(record), record.key).toEqual(record);
    }
    expect(new Set(sampleAnswers.map((record) => record.key))).toEqual(new Set(ANSWER_KEYS));
  });

  test('scope and value tables cover every key and agree with ANSWER_KEY_SCOPE', () => {
    expect(Object.keys(ANSWER_VALUE_SCHEMAS).sort()).toEqual([...ANSWER_KEYS].sort());
    expect(Object.keys(ANSWER_SCOPE_SCHEMAS).sort()).toEqual([...ANSWER_KEYS].sort());
    for (const key of ANSWER_KEYS) {
      const shape = ANSWER_SCOPE_SCHEMAS[key].shape as Record<
        string,
        { safeParse(v: unknown): { success: boolean } }
      >;
      const { required, optional } = ANSWER_KEY_SCOPE[key];
      expect(Object.keys(shape).sort(), key).toEqual([...required, ...optional].sort());
      for (const field of required) expect(shape[field]?.safeParse(undefined).success, key).toBe(false);
      for (const field of optional) expect(shape[field]?.safeParse(undefined).success, key).toBe(true);
    }
  });

  test('value is present exactly when the state is answered', () => {
    const base = { key: 'notice_period', scope: {}, reusePermission: 'always', expiresAt: null };
    expect(AnswerInputSchema.safeParse({ ...base, state: 'answered', value: { days: 30 } }).success).toBe(
      true,
    );
    expect(AnswerInputSchema.safeParse({ ...base, state: 'answered', value: null }).success).toBe(false);
    expect(AnswerInputSchema.safeParse({ ...base, state: 'unknown', value: null }).success).toBe(true);
    expect(
      AnswerInputSchema.safeParse({ ...base, state: 'prefer_not_to_say', value: { days: 30 } }).success,
    ).toBe(false);
  });

  test('wrong scope, wrong value shape and unknown keys are rejected', () => {
    const relocation = {
      key: 'relocation',
      scope: { country: 'AE' },
      state: 'answered',
      value: { answer: 'yes', conditions: null },
      reusePermission: 'always',
      expiresAt: null,
    };
    expect(AnswerInputSchema.safeParse(relocation).success).toBe(true);
    expect(AnswerInputSchema.safeParse({ ...relocation, scope: {} }).success).toBe(false);
    expect(
      AnswerInputSchema.safeParse({ ...relocation, scope: { country: 'AE', skillId: 'x' } }).success,
    ).toBe(false);
    expect(AnswerInputSchema.safeParse({ ...relocation, value: { months: 3 } }).success).toBe(false);
    expect(AnswerInputSchema.safeParse({ ...relocation, userId: ID.user }).success).toBe(false);
    expect(AnswerInputSchema.safeParse({ ...relocation, key: 'salary' }).success).toBe(false);
    // Total experience can never be scoped to a skill.
    const total = {
      ...relocation,
      key: 'experience.total',
      scope: { skillId: 'fortinet' },
      value: { months: 12 },
    };
    expect(AnswerInputSchema.safeParse(total).success).toBe(false);
  });

  test('money: bad currency and a range with min > max are rejected', () => {
    expect(MoneySchema.safeParse(money).success).toBe(true);
    expect(MoneySchema.safeParse({ ...money, currency: 'aed' }).success).toBe(false);
    expect(MoneySchema.safeParse({ ...money, currency: 'DHS!' }).success).toBe(false);
    expect(MoneySchema.safeParse({ ...money, basis: undefined }).success).toBe(false);
    expect(MoneySchema.safeParse({ ...money, amount: -1 }).success).toBe(false);
    const { amount: _amount, ...units } = money;
    const range = { ...units, type: 'range', min: 20000, max: 15000 };
    expect(MoneySchema.safeParse(range).success).toBe(false);
    expect(MoneySchema.safeParse({ ...range, min: 15000, max: 20000 }).success).toBe(true);
    expect(MoneySchema.safeParse({ ...money, min: 1 }).success).toBe(false);
    expect(
      PostingCompensationSchema.safeParse({ min: 9, max: 5, currency: 'AED', period: 'month' }).success,
    ).toBe(false);
  });
});

describe('forms and matching', () => {
  test('a form with sensitive and unit-bearing questions parses', () => {
    const parsed = FormSchemaSchema.parse(sampleForm);
    expect(parsed).toEqual(sampleForm);
    expect(parsed.questions.filter((q) => q.sensitivity !== 'none')).toHaveLength(2);
    expect(parsed.questions.find((q) => q.id === 'q-ctc')?.unit?.scale).toBe('lakh');
  });

  test('unknown provider keys are dropped, bad enums rejected', () => {
    const question = { ...sampleForm.questions[0], internalNote: 'x' };
    const parsed = FormSchemaSchema.parse({ ...sampleForm, questions: [question] });
    expect(parsed.questions[0]).not.toHaveProperty('internalNote');
    const bad = { ...sampleForm.questions[0], sensitivity: 'secret' };
    expect(FormSchemaSchema.safeParse({ ...sampleForm, questions: [bad] }).success).toBe(false);
    const semantic = { ...sampleForm.questions[0], semantic: { type: 'answer', key: 'salary' } };
    expect(FormSchemaSchema.safeParse({ ...sampleForm, questions: [semantic] }).success).toBe(false);
  });

  test('a MatchResult parses and out-of-range scores are rejected', () => {
    expect(MatchResultSchema.parse(sampleMatch)).toEqual(sampleMatch);
    expect(MatchResultSchema.safeParse({ ...sampleMatch, score: 101 }).success).toBe(false);
    expect(MatchResultSchema.safeParse({ ...sampleMatch, coverage: 1.5 }).success).toBe(false);
    const signals = { ...sampleMatch.signals, compensation: undefined };
    expect(MatchResultSchema.safeParse({ ...sampleMatch, signals }).success).toBe(false);
  });
});

describe('applications and runs', () => {
  test('an ApplicationDetail parses and extra fields never leak', () => {
    expect(ApplicationDetailSchema.parse(sampleApplicationDetail)).toEqual(sampleApplicationDetail);
    const leaky = { ...sampleApplicationDetail, userId: ID.user, storageKey: 'cv/x/original' };
    const parsed = ApplicationDetailSchema.parse(leaky);
    expect(parsed).not.toHaveProperty('userId');
    expect(parsed).not.toHaveProperty('storageKey');
    expect(routes.applicationGet.response.parse(leaky)).toEqual(sampleApplicationDetail);
  });

  test('an unknown status or review reason is rejected', () => {
    expect(ApplicationDetailSchema.safeParse({ ...sampleApplicationDetail, status: 'applied' }).success).toBe(
      false,
    );
    const draft = sampleApplicationDetail.draft;
    const answers = [
      { questionId: 'q-1', status: 'needs_review', reason: 'because', detail: '', suggestion: null },
    ];
    expect(
      ApplicationDetailSchema.safeParse({ ...sampleApplicationDetail, draft: { ...draft, answers } }).success,
    ).toBe(false);
  });

  test('an AutoRunPreview parses', () => {
    expect(AutoRunPreviewSchema.parse(sampleRunPreview)).toEqual(sampleRunPreview);
  });

  test('a run needs a literal acknowledgement, at least one application and bounded caps', () => {
    const body = {
      applicationIds: [ID.application],
      cvAssetId: ID.cv,
      perRunCap: 5,
      perDayCap: 10,
      expiresAt: LATER,
      consent: { textVersion: '2026-12', acknowledged: true },
    };
    expect(AutoRunStartBodySchema.safeParse(body).success).toBe(true);
    const unacknowledged = { ...body, consent: { textVersion: '2026-12', acknowledged: false } };
    expect(AutoRunStartBodySchema.safeParse(unacknowledged).success).toBe(false);
    expect(AutoRunStartBodySchema.safeParse({ ...body, applicationIds: [] }).success).toBe(false);
    expect(AutoRunStartBodySchema.safeParse({ ...body, perRunCap: 0 }).success).toBe(false);
    expect(AutoRunStartBodySchema.safeParse({ ...body, perRunCap: 5000 }).success).toBe(false);
    expect(AutoRunStartBodySchema.safeParse({ ...body, userId: ID.user }).success).toBe(false);
  });

  test('events carry typed names; run-level events have no application', () => {
    const event = {
      seq: 7,
      applicationId: ID.application,
      runId: ID.run,
      type: 'status_changed',
      fromStatus: 'queued',
      toStatus: 'submitting',
      detail: { attemptNo: 1, host: 'jobs.example.test' },
      at: NOW,
    };
    expect(ApplicationEventSchema.safeParse(event).success).toBe(true);
    expect(ApplicationEventSchema.safeParse({ ...event, type: 'something_else' }).success).toBe(false);
    expect(ApplicationEventSchema.safeParse({ ...event, detail: { nested: { a: 1 } } }).success).toBe(false);
    const runEvent = { ...event, applicationId: null, type: 'run_paused', fromStatus: null, toStatus: null };
    expect(RunEventSchema.safeParse(runEvent).success).toBe(true);
    expect(ApplicationEventSchema.safeParse(runEvent).success).toBe(false);
  });

  test('a manual import rejects unknown keys and over-long text', () => {
    const body = { url: 'https://jobs.example.test/1', title: 'Network Engineer', company: 'Acme Networks' };
    expect(JobImportManualBodySchema.safeParse(body).success).toBe(true);
    expect(
      JobImportManualBodySchema.safeParse({ ...body, portal: 'naukri', routeLabel: 'native' }).success,
    ).toBe(true);
    expect(JobImportManualBodySchema.safeParse({ ...body, routeLabel: 'unknown' }).success).toBe(false);
    expect(JobImportManualBodySchema.safeParse({ ...body, ownerUserId: ID.user }).success).toBe(false);
    expect(
      JobImportManualBodySchema.safeParse({ ...body, descriptionText: 'x'.repeat(20_001) }).success,
    ).toBe(false);
  });

  test('account deletion needs the exact phrase', () => {
    expect(AccountDeleteBodySchema.safeParse({ confirm: 'DELETE MY ACCOUNT' }).success).toBe(true);
    expect(AccountDeleteBodySchema.safeParse({ confirm: 'delete my account' }).success).toBe(false);
  });
});

describe('providers, consent and queue', () => {
  test('a 2xx without the acceptance signal cannot be expressed as accepted', () => {
    expect(SubmitResultSchema.safeParse({ outcome: 'accepted' }).success).toBe(false);
    const receipt = { providerReceiptId: 'rcpt-1', acceptedAt: NOW, summary: { applicationId: 'se-app-1' } };
    expect(SubmitResultSchema.safeParse({ outcome: 'accepted', receipt }).success).toBe(true);
    const ambiguous = {
      outcome: 'ambiguous',
      reason: 'no_acceptance_signal',
      detail: 'HTTP 200 without status',
    };
    expect(SubmitResultSchema.safeParse(ambiguous).success).toBe(true);
  });

  test('kill switch scopes are global or one known provider', () => {
    expect(KillSwitchScopeSchema.safeParse('global').success).toBe(true);
    expect(KillSwitchScopeSchema.safeParse('provider:sample_employer').success).toBe(true);
    expect(KillSwitchScopeSchema.safeParse('provider:linkedin').success).toBe(false);
  });

  test('an auto-run consent scope records exactly what was agreed', () => {
    const scope = {
      kind: 'auto_run',
      applicationIds: [ID.application],
      targets: [{ provider: 'sample_employer', tenant: 'acme-demo', employer: 'Acme Networks' }],
      cvAssetId: ID.cv,
      perRunCap: 5,
      perDayCap: 10,
      expiresAt: LATER,
      rules: sampleRunPreview.rules,
      answerPolicy: sampleRunPreview.answerPolicy,
      text: sampleRunPreview.consent.text,
    };
    expect(ConsentScopeSchema.safeParse(scope).success).toBe(true);
    expect(ConsentScopeSchema.safeParse({ ...scope, applicationIds: [] }).success).toBe(false);
    expect(ConsentScopeSchema.safeParse({ ...scope, kind: 'everything' }).success).toBe(false);
  });

  test('there is a strict payload schema for every job kind', () => {
    expect(Object.keys(JOB_PAYLOAD_SCHEMAS).sort()).toEqual([...JOB_KINDS].sort());
    expect(QueueJobSchema.safeParse({ kind: 'cv.process', payload: { cvAssetId: ID.cv } }).success).toBe(
      true,
    );
    expect(QueueJobSchema.safeParse({ kind: 'maintenance.sweep', payload: {} }).success).toBe(true);
    const submit = { applicationId: ID.application, runId: ID.run };
    expect(QueueJobSchema.safeParse({ kind: 'application.submit', payload: submit }).success).toBe(true);
    expect(
      QueueJobSchema.safeParse({ kind: 'application.submit', payload: { ...submit, userId: ID.user } })
        .success,
    ).toBe(false);
    expect(QueueJobSchema.safeParse({ kind: 'cv.process', payload: { cvAssetId: 'x' } }).success).toBe(false);
    expect(QueueJobSchema.safeParse({ kind: 'shell.exec', payload: {} }).success).toBe(false);
  });
});

describe('answer types', () => {
  test('each key keeps its own scope and value shape', () => {
    expectTypeOf<AnswerValueOf<'notice_period'>>().toEqualTypeOf<{ days: number }>();
    expectTypeOf<AnswerValueOf<'sponsorship_required'>>().toEqualTypeOf<{ answer: TriState }>();
    expectTypeOf<AnswerRecordOf<'experience.skill'>['scope']>().toEqualTypeOf<{ skillId: string }>();
    expectTypeOf<AnswerRecordOf<'relocation'>['value']>().toEqualTypeOf<{
      answer: TriState;
      conditions: string | null;
    } | null>();
    expectTypeOf<AnswerRecord['key']>().toEqualTypeOf<AnswerKey>();
  });
});

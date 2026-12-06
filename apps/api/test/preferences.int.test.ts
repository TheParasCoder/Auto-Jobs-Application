// Preferences, verified answers and the questionnaire over HTTP: defaults, the optimistic version,
// validation, answer history, the completion matrix, and that one user never sees another's records.
import { DEFAULT_PREFERENCES, QuestionnaireStatusSchema } from '@jaa/contracts';
import type { AnswerInput, AnswerRecord, Preferences, QuestionnaireStatus } from '@jaa/contracts';
import { answerScopeHash, assertOnboardingComplete } from '@jaa/core';
import { createTestContext, createUser, signInAs } from '@jaa/core/testing';
import type { TestContext } from '@jaa/core/testing';
import { auditEvents, candidateProfiles, cvAssets, profileRevisions, verifiedAnswers } from '@jaa/db';
import { emptyProfile } from '@jaa/domain';
import { cvObjectKey } from '@jaa/platform';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/index';
import { bearer, errorOf, EXTENSION_ORIGIN, SOME_UUID, withConfig } from './support';

let t: TestContext;
let app: FastifyInstance;

interface Session {
  userId: string;
  accessToken: string;
}

async function newUser(): Promise<Session> {
  const { subject } = await createUser(t.ctx);
  const signedIn = await signInAs(t.ctx, subject);
  return { userId: signedIn.userId, accessToken: signedIn.accessToken };
}

function get(session: Session, url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers: bearer(session.accessToken) });
}

function send(
  session: Session,
  method: 'PUT' | 'POST' | 'DELETE',
  url: string,
  payload?: unknown,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    headers: {
      ...bearer(session.accessToken),
      origin: EXTENSION_ORIGIN,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
}

function preferences(overrides: Partial<Preferences> = {}): Preferences {
  return {
    ...structuredClone(DEFAULT_PREFERENCES),
    targetTitles: ['Network Engineer'],
    useSuggestedTitles: false,
    locations: [{ city: 'Dubai', country: 'AE' }],
    workModes: ['onsite', 'hybrid'],
    employmentTypes: ['full_time'],
    relocation: { willing: 'no' },
    market: { country: 'AE', currency: 'AED' },
    ...overrides,
  };
}

function answer<K extends AnswerInput['key']>(
  key: K,
  scope: Extract<AnswerInput, { key: K }>['scope'],
  value: Extract<AnswerInput, { key: K }>['value'],
  extra: Partial<Pick<AnswerInput, 'state' | 'reusePermission' | 'expiresAt'>> = {},
): AnswerInput {
  return {
    key,
    scope,
    state: value === null ? 'prefer_not_to_say' : 'answered',
    value,
    reusePermission: 'ask_each_time',
    expiresAt: null,
    ...extra,
  } as AnswerInput;
}

const AED_MONTHLY = {
  type: 'amount',
  amount: 15000,
  currency: 'AED',
  period: 'month',
  basis: 'gross',
  component: 'base',
} as const;

async function putAnswerOk(session: Session, input: AnswerInput): Promise<AnswerRecord> {
  const response = await send(session, 'PUT', '/v1/answers', input);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<AnswerRecord>();
}

async function questionnaire(session: Session): Promise<QuestionnaireStatus> {
  const response = await get(session, '/v1/questionnaire');
  expect(response.statusCode, response.body).toBe(200);
  return QuestionnaireStatusSchema.parse(response.json());
}

function missing(status: QuestionnaireStatus): string[] {
  return status.items.filter((item) => item.required && !item.satisfied).map((item) => item.id);
}

beforeAll(async () => {
  t = await createTestContext({ now: '2026-12-06T09:00:00.000Z' });
  app = buildApp(withConfig(t.ctx, { rateLimits: { general: { max: 100_000, windowSeconds: 60 } } }));
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await t.close();
});

describe('preferences', () => {
  it('answers the defaults at version 0 before anything is saved: nothing is pre-answered', async () => {
    const user = await newUser();
    const response = await get(user, '/v1/preferences');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: DEFAULT_PREFERENCES, version: 0 });
    expect(response.json().data.rankingWeights).toEqual({
      skills: 35,
      title: 25,
      location: 20,
      experience: 15,
      compensation: 5,
    });
    expect(response.json().data.autoApply).toEqual({ perRunCap: 5, perDayCap: 10 });
  });

  it('saves with an optimistic version and refuses a stale write', async () => {
    const user = await newUser();
    const first = await send(user, 'PUT', '/v1/preferences', { data: preferences(), expectedVersion: null });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({ data: preferences(), version: 1 });
    expect((await get(user, '/v1/preferences')).json()).toEqual({ data: preferences(), version: 1 });

    // A second "first save" (another panel that never reloaded) must not overwrite.
    for (const expectedVersion of [null, 0, 7]) {
      const stale = await send(user, 'PUT', '/v1/preferences', {
        data: preferences({ targetTitles: ['Overwritten'] }),
        expectedVersion,
      });
      expect(stale.statusCode).toBe(409);
      expect(errorOf(stale).code).toBe('version_conflict');
      expect(errorOf(stale).details).toEqual({ currentVersion: 1 });
    }
    expect((await get(user, '/v1/preferences')).json().data.targetTitles).toEqual(['Network Engineer']);

    const second = await send(user, 'PUT', '/v1/preferences', {
      data: preferences({ routeFilter: 'easy_onsite', autoApply: { perRunCap: 3, perDayCap: 6 } }),
      expectedVersion: 1,
    });
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json().version).toBe(2);
    expect(second.json().data.routeFilter).toBe('easy_onsite');
    expect(second.json().data.autoApply).toEqual({ perRunCap: 3, perDayCap: 6 });
  });

  it('accepts expectedVersion 0 for the first save and tidies lists', async () => {
    const user = await newUser();
    const saved = await send(user, 'PUT', '/v1/preferences', {
      data: preferences({
        targetTitles: ['  Network   Engineer ', 'network engineer', 'IT Support Engineer'],
        locations: [
          { city: ' Dubai ', country: 'AE' },
          { city: 'dubai', country: 'AE' },
          { city: null, country: 'IN' },
        ],
      }),
      expectedVersion: 0,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().version).toBe(1);
    expect(saved.json().data.targetTitles).toEqual(['Network Engineer', 'IT Support Engineer']);
    expect(saved.json().data.locations).toEqual([
      { city: 'Dubai', country: 'AE' },
      { city: null, country: 'IN' },
    ]);
  });

  it('rejects invalid weights, caps, currencies, countries, boards and unknown keys', async () => {
    const user = await newUser();
    const cases: [string, unknown][] = [
      [
        'weights not summing to 100',
        preferences({
          rankingWeights: { skills: 35, title: 25, location: 20, experience: 15, compensation: 4 },
        }),
      ],
      [
        'a fractional weight',
        preferences({
          rankingWeights: { skills: 35.5, title: 24.5, location: 20, experience: 15, compensation: 5 },
        }),
      ],
      [
        'a negative weight',
        preferences({
          rankingWeights: { skills: 105, title: -5, location: 0, experience: 0, compensation: 0 },
        }),
      ],
      ['a per-run cap of zero', preferences({ autoApply: { perRunCap: 0, perDayCap: 10 } })],
      ['a per-run cap above the maximum', preferences({ autoApply: { perRunCap: 51, perDayCap: 10 } })],
      ['a per-day cap above the maximum', preferences({ autoApply: { perRunCap: 5, perDayCap: 201 } })],
      ['a fractional cap', preferences({ autoApply: { perRunCap: 2.5, perDayCap: 10 } })],
      ['a lower-case currency', preferences({ market: { country: 'AE', currency: 'aed' } })],
      ['a currency that does not exist', preferences({ market: { country: 'AE', currency: 'ZZZ' } })],
      ['a country that does not exist', preferences({ market: { country: 'ZZ', currency: 'AED' } })],
      ['a target country that does not exist', preferences({ locations: [{ city: null, country: 'QQ' }] })],
      ['a board that does not exist', preferences({ sources: { boardIds: [SOME_UUID] } })],
      ['an unknown key', { ...preferences(), ownerId: SOME_UUID }],
      ['a missing section', { ...preferences(), hardRules: undefined }],
    ];
    for (const [label, data] of cases) {
      const response = await send(user, 'PUT', '/v1/preferences', { data, expectedVersion: null });
      expect(response.statusCode, label).toBe(400);
      expect(errorOf(response).code, label).toBe('validation_failed');
    }
    const currency = await send(user, 'PUT', '/v1/preferences', {
      data: preferences({ market: { country: 'AE', currency: 'ZZZ' } }),
      expectedVersion: null,
    });
    expect(errorOf(currency).details).toEqual({
      issues: [{ path: 'data.market.currency', code: 'unknown_currency', message: expect.any(String) }],
    });
    // Nothing was stored by any of the refused writes.
    expect((await get(user, '/v1/preferences')).json().version).toBe(0);

    // A real board of the source list is accepted.
    const boardId = Object.values(t.seeded.boards)[0]!;
    const ok = await send(user, 'PUT', '/v1/preferences', {
      data: preferences({ sources: { boardIds: [boardId, boardId] } }),
      expectedVersion: null,
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data.sources).toEqual({ boardIds: [boardId] });
  });

  it("keeps each user's preferences apart", async () => {
    const a = await newUser();
    const b = await newUser();
    await send(a, 'PUT', '/v1/preferences', { data: preferences(), expectedVersion: null });
    expect((await get(b, '/v1/preferences')).json()).toEqual({ data: DEFAULT_PREFERENCES, version: 0 });
    // B's first save is B's version 1, whatever A has done.
    const saved = await send(b, 'PUT', '/v1/preferences', {
      data: preferences({ targetTitles: ['AV Support Engineer'] }),
      expectedVersion: null,
    });
    expect(saved.json().version).toBe(1);
    expect((await get(a, '/v1/preferences')).json().data.targetTitles).toEqual(['Network Engineer']);
  });
});

describe('answers', () => {
  it('supersedes the previous record for the same key and scope and keeps the history', async () => {
    const user = await newUser();
    const firstAt = t.clock.now().toISOString();
    const first = await putAnswerOk(user, answer('notice_period', {}, { days: 30 }));
    expect(first).toMatchObject({
      key: 'notice_period',
      scope: {},
      state: 'answered',
      value: { days: 30 },
      source: 'user',
      reusePermission: 'ask_each_time',
      approvedAt: firstAt,
      expiresAt: null,
    });

    // Minutes, not hours: the access token of the session lives ten minutes.
    t.clock.advance(90_000);
    const secondAt = t.clock.now().toISOString();
    expect(secondAt).not.toBe(firstAt);
    const second = await putAnswerOk(
      user,
      answer('notice_period', {}, { days: 60 }, { reusePermission: 'always' }),
    );
    expect(second.id).not.toBe(first.id);
    expect(second.approvedAt).toBe(secondAt);

    const listed = await get(user, '/v1/answers');
    expect(listed.json().items).toEqual([second]);

    const rows = await t.ctx.db
      .select()
      .from(verifiedAnswers)
      .where(eq(verifiedAnswers.userId, user.userId))
      .orderBy(asc(verifiedAnswers.approvedAt));
    expect(rows.map((row) => [row.id, row.value, row.supersededAt?.toISOString() ?? null])).toEqual([
      [first.id, { days: 30 }, secondAt],
      [second.id, { days: 60 }, null],
    ]);
    expect(new Set(rows.map((row) => row.scopeHash))).toEqual(
      new Set([answerScopeHash('notice_period', {})]),
    );
  });

  it('treats spelling variants of a scope as the same scope and different scopes as different', async () => {
    const user = await newUser();
    const dubai = await putAnswerOk(
      user,
      answer('relocation', { country: 'AE', city: 'Dubai' }, { answer: 'yes', conditions: null }),
    );
    const again = await putAnswerOk(
      user,
      answer(
        'relocation',
        { country: 'AE', city: '  dubai ' },
        { answer: 'conditional', conditions: 'Visa' },
      ),
    );
    const abuDhabi = await putAnswerOk(
      user,
      answer('relocation', { country: 'AE', city: 'Abu Dhabi' }, { answer: 'no', conditions: null }),
    );
    const bangalore = await putAnswerOk(
      user,
      answer('relocation', { country: 'IN', city: 'Bangalore' }, { answer: 'yes', conditions: null }),
    );
    const bengaluru = await putAnswerOk(
      user,
      answer('relocation', { country: 'IN', city: 'Bengaluru' }, { answer: 'no', conditions: null }),
    );
    const items = (await get(user, '/v1/answers')).json<{ items: AnswerRecord[] }>().items;
    expect(items.map((item) => item.id).sort()).toEqual([again.id, abuDhabi.id, bengaluru.id].sort());
    expect(items.some((item) => item.id === dubai.id || item.id === bangalore.id)).toBe(false);
    expect(again.scope).toEqual({ country: 'AE', city: 'dubai' });

    const hashes = await t.ctx.db
      .select({ scopeHash: verifiedAnswers.scopeHash })
      .from(verifiedAnswers)
      .where(eq(verifiedAnswers.userId, user.userId));
    expect(new Set(hashes.map((row) => row.scopeHash)).size).toBe(3);
    expect(hashes.every((row) => /^[0-9a-f]{64}$/.test(row.scopeHash))).toBe(true);
  });

  it('keeps market-specific compensation apart: AED monthly and INR annual are two records', async () => {
    const user = await newUser();
    const aed = await putAnswerOk(
      user,
      answer(
        'compensation.expected',
        { country: 'AE' },
        { money: AED_MONTHLY, allowPeriodConversion: false },
      ),
    );
    const inr = await putAnswerOk(
      user,
      answer(
        'compensation.expected',
        { country: 'IN' },
        {
          money: {
            type: 'range',
            min: 1800000,
            max: 2400000,
            currency: 'INR',
            period: 'year',
            basis: 'gross',
            component: 'total',
          },
          allowPeriodConversion: true,
        },
      ),
    );
    const general = await putAnswerOk(
      user,
      answer('compensation.expected', {}, { money: AED_MONTHLY, allowPeriodConversion: false }),
    );
    const items = (await get(user, '/v1/answers')).json<{ items: AnswerRecord[] }>().items;
    expect(items.map((item) => item.id).sort()).toEqual([aed.id, inr.id, general.id].sort());
  });

  it('rejects answers the contract or the domain does not allow', async () => {
    const user = await newUser();
    const cases: [string, unknown][] = [
      ['an unknown key', { ...answer('notice_period', {}, { days: 30 }), key: 'favourite_colour' }],
      [
        'a value with state prefer_not_to_say',
        answer('notice_period', {}, { days: 30 }, { state: 'prefer_not_to_say' }),
      ],
      ['state answered without a value', answer('notice_period', {}, null, { state: 'answered' })],
      [
        'a scope the key does not take',
        { ...answer('notice_period', {}, { days: 30 }), scope: { country: 'AE' } },
      ],
      [
        'a missing required scope',
        { ...answer('work_authorization', { country: 'AE' }, { answer: 'yes', detail: null }), scope: {} },
      ],
      ['a country that does not exist', answer('sponsorship_required', { country: 'ZZ' }, { answer: 'no' })],
      [
        'a currency that does not exist',
        answer(
          'compensation.expected',
          { country: 'AE' },
          { money: { ...AED_MONTHLY, currency: 'ZZZ' }, allowPeriodConversion: false },
        ),
      ],
      [
        'a range with min above max',
        answer(
          'compensation.expected',
          {},
          {
            money: {
              type: 'range',
              min: 20,
              max: 10,
              currency: 'AED',
              period: 'month',
              basis: 'gross',
              component: 'base',
            },
            allowPeriodConversion: false,
          },
        ),
      ],
      [
        'money without a pay period',
        {
          ...answer('compensation.expected', {}, null),
          state: 'answered',
          value: {
            money: { type: 'amount', amount: 1, currency: 'AED', basis: 'gross', component: 'base' },
            allowPeriodConversion: false,
          },
        },
      ],
      [
        'an expiry in the past',
        answer('notice_period', {}, { days: 30 }, { expiresAt: '2026-01-01T00:00:00.000Z' }),
      ],
      ['a client-supplied owner', { ...answer('notice_period', {}, { days: 30 }), userId: SOME_UUID }],
      ['a client-supplied source', { ...answer('notice_period', {}, { days: 30 }), source: 'cv_evidence' }],
    ];
    for (const [label, body] of cases) {
      const response = await send(user, 'PUT', '/v1/answers', body);
      expect(response.statusCode, label).toBe(400);
      expect(errorOf(response).code, label).toBe('validation_failed');
    }
    expect((await get(user, '/v1/answers')).json()).toEqual({ items: [] });
  });

  it('deletes an answer with its history, and only for its owner', async () => {
    const owner = await newUser();
    const other = await newUser();
    await putAnswerOk(owner, answer('experience.skill', { skillId: 'fortinet' }, { months: 12 }));
    const current = await putAnswerOk(
      owner,
      answer('experience.skill', { skillId: 'fortinet' }, { months: 30 }),
    );
    const kept = await putAnswerOk(owner, answer('experience.skill', { skillId: 'cisco' }, { months: 48 }));
    const others = await putAnswerOk(
      other,
      answer('experience.skill', { skillId: 'fortinet' }, { months: 6 }),
    );

    // Another user's id is indistinguishable from an id that does not exist.
    for (const [session, id] of [
      [other, current.id],
      [owner, others.id],
      [owner, SOME_UUID],
    ] as const) {
      const refused = await send(session, 'DELETE', `/v1/answers/${id}`);
      expect(refused.statusCode).toBe(404);
      expect(errorOf(refused).code).toBe('not_found');
    }
    expect((await send(owner, 'DELETE', '/v1/answers/not-a-uuid')).statusCode).toBe(400);

    const deleted = await send(owner, 'DELETE', `/v1/answers/${current.id}`);
    expect(deleted.statusCode).toBe(204);
    expect(deleted.body).toBe('');
    expect((await get(owner, '/v1/answers')).json().items).toEqual([kept]);
    expect((await get(other, '/v1/answers')).json().items).toEqual([others]);
    const left = await t.ctx.db
      .select({ id: verifiedAnswers.id })
      .from(verifiedAnswers)
      .where(and(eq(verifiedAnswers.userId, owner.userId), eq(verifiedAnswers.key, 'experience.skill')));
    expect(left).toEqual([{ id: kept.id }]);
    expect((await send(owner, 'DELETE', `/v1/answers/${current.id}`)).statusCode).toBe(404);
  });

  it("never lists another user's answers", async () => {
    const a = await newUser();
    const b = await newUser();
    const mine = await putAnswerOk(a, answer('notice_period', {}, { days: 30 }));
    const theirs = await putAnswerOk(b, answer('notice_period', {}, { days: 90 }));
    expect((await get(a, '/v1/answers')).json().items).toEqual([mine]);
    expect((await get(b, '/v1/answers')).json().items).toEqual([theirs]);
  });
});

describe('questionnaire', () => {
  it('walks from nothing answered to complete, one item at a time', async () => {
    const user = await newUser();
    let status = await questionnaire(user);
    expect(status.complete).toBe(false);
    expect(status.items.filter((item) => item.satisfied)).toEqual([]);
    expect(missing(status)).toEqual([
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

    const refused = await send(user, 'POST', '/v1/questionnaire/complete');
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused).code).toBe('onboarding_incomplete');
    expect(errorOf(refused).details).toEqual({ missing: missing(status) });
    expect((await get(user, '/v1/me')).json().onboarding.questionnaireComplete).toBe(false);

    // Preferences satisfy the preference items; each target country then needs its own two answers.
    await send(user, 'PUT', '/v1/preferences', { data: preferences(), expectedVersion: null });
    status = await questionnaire(user);
    expect(missing(status)).toEqual([
      'experience_total',
      'compensation_expected',
      'notice_period',
      'earliest_start',
      'work_authorization:AE',
      'sponsorship_required:AE',
    ]);

    const steps: [AnswerInput, string][] = [
      [answer('experience.total', {}, { months: 74 }), 'experience_total'],
      [
        answer(
          'compensation.expected',
          { country: 'AE' },
          { money: AED_MONTHLY, allowPeriodConversion: false },
        ),
        'compensation_expected',
      ],
      // "Not sure" and "prefer not to say" are answers: the item is done, the job goes to review later.
      [answer('notice_period', {}, null, { state: 'unknown' }), 'notice_period'],
      [answer('earliest_start', {}, { afterNoticePeriod: true }), 'earliest_start'],
      [answer('work_authorization', { country: 'AE' }, null), 'work_authorization:AE'],
      [answer('sponsorship_required', { country: 'AE' }, { answer: 'yes' }), 'sponsorship_required:AE'],
    ];
    for (const [input, itemId] of steps) {
      expect(missing(await questionnaire(user))).toContain(itemId);
      await putAnswerOk(user, input);
      expect(missing(await questionnaire(user))).not.toContain(itemId);
    }

    status = await questionnaire(user);
    expect(status.complete).toBe(true);
    expect(status.items.find((item) => item.id === 'notice_period')).toMatchObject({ state: 'unknown' });
    expect(status.items.find((item) => item.id === 'work_authorization:AE')).toMatchObject({
      state: 'prefer_not_to_say',
    });

    t.clock.advance(60_000);
    const completedAt = t.clock.now().toISOString();
    const done = await send(user, 'POST', '/v1/questionnaire/complete');
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toEqual(status);
    expect((await get(user, '/v1/me')).json().onboarding.questionnaireComplete).toBe(true);
    const [profile] = await t.ctx.db
      .select()
      .from(candidateProfiles)
      .where(eq(candidateProfiles.userId, user.userId));
    expect(profile?.questionnaireCompletedAt?.toISOString()).toBe(completedAt);

    // Completing again is harmless and keeps the first completion time.
    t.clock.advance(60_000);
    expect((await send(user, 'POST', '/v1/questionnaire/complete')).statusCode).toBe(200);
    const [again] = await t.ctx.db
      .select()
      .from(candidateProfiles)
      .where(eq(candidateProfiles.userId, user.userId));
    expect(again?.questionnaireCompletedAt?.toISOString()).toBe(completedAt);
  });

  it('lets current pay stay unanswered or be withheld, and never requires it', async () => {
    const user = await newUser();
    await send(user, 'PUT', '/v1/preferences', { data: preferences(), expectedVersion: null });
    for (const input of [
      answer('experience.total', {}, { months: 74 }),
      answer('compensation.expected', {}, { money: AED_MONTHLY, allowPeriodConversion: false }),
      answer('notice_period', {}, { days: 30 }),
      answer('earliest_start', {}, { date: '2027-02-01' }),
      answer('work_authorization', { country: 'AE' }, { answer: 'yes', detail: null }),
      answer('sponsorship_required', { country: 'AE' }, { answer: 'no' }),
    ]) {
      await putAnswerOk(user, input);
    }

    // Unanswered: the item is optional and open, the questionnaire is complete.
    let status = await questionnaire(user);
    expect(status.items.find((item) => item.id === 'compensation_current')).toEqual({
      id: 'compensation_current',
      required: false,
      satisfied: false,
      state: 'missing',
    });
    expect(status.complete).toBe(true);
    expect((await send(user, 'POST', '/v1/questionnaire/complete')).statusCode).toBe(200);

    // Withheld: stored as a record without a value; nothing is invented for it.
    const withheld = await putAnswerOk(user, answer('compensation.current', {}, null));
    expect(withheld).toMatchObject({ state: 'prefer_not_to_say', value: null });
    status = await questionnaire(user);
    expect(status.items.find((item) => item.id === 'compensation_current')).toMatchObject({
      required: false,
      satisfied: true,
      state: 'prefer_not_to_say',
    });
    expect(status.complete).toBe(true);
    const [row] = await t.ctx.db
      .select()
      .from(verifiedAnswers)
      .where(and(eq(verifiedAnswers.userId, user.userId), eq(verifiedAnswers.key, 'compensation.current')));
    expect(row?.value).toBeNull();

    // "Withheld" with a figure attached is refused rather than silently stored.
    const sneaky = await send(user, 'PUT', '/v1/answers', {
      ...answer('compensation.current', {}, { money: AED_MONTHLY, allowPeriodConversion: false }),
      state: 'prefer_not_to_say',
    });
    expect(sneaky.statusCode).toBe(400);

    // Deleting it puts the item back to open; still complete.
    expect((await send(user, 'DELETE', `/v1/answers/${withheld.id}`)).statusCode).toBe(204);
    status = await questionnaire(user);
    expect(status.items.find((item) => item.id === 'compensation_current')).toMatchObject({
      state: 'missing',
    });
    expect(status.complete).toBe(true);
  });

  it('asks for each relocation destination, each target country and an unexpired answer', async () => {
    const user = await newUser();
    const noticeExpiresAt = new Date(t.clock.now().getTime() + 5 * 60_000).toISOString();
    await send(user, 'PUT', '/v1/preferences', {
      data: preferences({
        relocation: { willing: 'yes' },
        locations: [
          { city: 'Dubai', country: 'AE' },
          { city: 'Bengaluru', country: 'IN' },
        ],
      }),
      expectedVersion: null,
    });
    for (const input of [
      answer('experience.total', {}, { months: 74 }),
      answer(
        'compensation.expected',
        { country: 'AE' },
        { money: AED_MONTHLY, allowPeriodConversion: false },
      ),
      answer('notice_period', {}, { days: 30 }, { expiresAt: noticeExpiresAt }),
      answer('earliest_start', {}, { afterNoticePeriod: true }),
      answer('work_authorization', { country: 'AE' }, { answer: 'yes', detail: null }),
      answer('sponsorship_required', { country: 'AE' }, { answer: 'no' }),
    ]) {
      await putAnswerOk(user, input);
    }
    expect(missing(await questionnaire(user))).toEqual([
      'relocation:AE:Dubai',
      'relocation:IN:Bengaluru',
      'work_authorization:IN',
      'sponsorship_required:IN',
    ]);
    const refused = await send(user, 'POST', '/v1/questionnaire/complete');
    expect(errorOf(refused).details).toEqual({
      missing: [
        'relocation:AE:Dubai',
        'relocation:IN:Bengaluru',
        'work_authorization:IN',
        'sponsorship_required:IN',
      ],
    });

    await putAnswerOk(
      user,
      answer('relocation', { country: 'AE', city: 'Dubai' }, { answer: 'yes', conditions: null }),
    );
    // Saved as "Bangalore": the same destination as the listed "Bengaluru".
    await putAnswerOk(
      user,
      answer(
        'relocation',
        { country: 'IN', city: 'Bangalore' },
        { answer: 'conditional', conditions: 'Family visa' },
      ),
    );
    await putAnswerOk(user, answer('work_authorization', { country: 'IN' }, { answer: 'yes', detail: null }));
    await putAnswerOk(user, answer('sponsorship_required', { country: 'IN' }, null, { state: 'unknown' }));
    expect((await questionnaire(user)).complete).toBe(true);

    // The market answer for another country does not stand in for the default market.
    const other = await newUser();
    await send(other, 'PUT', '/v1/preferences', { data: preferences(), expectedVersion: null });
    await putAnswerOk(
      other,
      answer(
        'compensation.expected',
        { country: 'IN' },
        { money: { ...AED_MONTHLY, currency: 'INR', period: 'year' }, allowPeriodConversion: false },
      ),
    );
    expect(missing(await questionnaire(other))).toContain('compensation_expected');

    // Once the notice period answer expires the item is open again and completion is refused.
    t.clock.advance(6 * 60_000);
    expect(missing(await questionnaire(user))).toEqual(['notice_period']);
    expect((await send(user, 'POST', '/v1/questionnaire/complete')).statusCode).toBe(409);
  });

  it('assertOnboardingComplete names the open steps and passes once all four are done', async () => {
    const user = await newUser();
    await expect(assertOnboardingComplete(t.ctx, t.ctx.db, user.userId)).rejects.toMatchObject({
      code: 'onboarding_incomplete',
      details: { missing: ['cv', 'active_cv', 'profile', 'questionnaire'] },
    });

    await send(user, 'PUT', '/v1/preferences', { data: preferences(), expectedVersion: null });
    for (const input of [
      answer('experience.total', {}, { months: 74 }),
      answer('compensation.expected', {}, { money: AED_MONTHLY, allowPeriodConversion: false }),
      answer('notice_period', {}, { days: 30 }),
      answer('earliest_start', {}, { afterNoticePeriod: true }),
      answer('work_authorization', { country: 'AE' }, { answer: 'yes', detail: null }),
      answer('sponsorship_required', { country: 'AE' }, { answer: 'no' }),
    ]) {
      await putAnswerOk(user, input);
    }
    expect((await send(user, 'POST', '/v1/questionnaire/complete')).statusCode).toBe(200);
    await expect(assertOnboardingComplete(t.ctx, t.ctx.db, user.userId)).rejects.toMatchObject({
      details: { missing: ['cv', 'active_cv', 'profile'] },
    });

    const now = t.clock.now();
    const assetId = '6b1f0a52-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
    await t.ctx.db.insert(cvAssets).values({
      id: assetId,
      userId: user.userId,
      versionNo: 1,
      originalFilename: 'cv.pdf',
      declaredMime: 'application/pdf',
      detectedType: 'pdf',
      sizeBytes: 10,
      sha256: 'a'.repeat(64),
      storageKey: cvObjectKey('clean', user.userId, assetId, 'pdf'),
      status: 'parsed',
      parsedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await t.ctx.db
      .update(candidateProfiles)
      .set({ activeCvAssetId: assetId, updatedAt: now })
      .where(eq(candidateProfiles.userId, user.userId));
    await t.ctx.db.insert(profileRevisions).values({
      userId: user.userId,
      revisionNo: 1,
      status: 'approved',
      data: emptyProfile(),
      approvedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    // Also usable inside a transaction, with the transaction handle only.
    await t.ctx.db.transaction(async (tx) => {
      await expect(assertOnboardingComplete(t.ctx, tx, user.userId)).resolves.toBeUndefined();
    });
  });

  it("computes each user's status from their own records only", async () => {
    const a = await newUser();
    const b = await newUser();
    await send(a, 'PUT', '/v1/preferences', { data: preferences(), expectedVersion: null });
    await putAnswerOk(a, answer('notice_period', {}, { days: 30 }));
    const status = await questionnaire(b);
    expect(status.items.filter((item) => item.satisfied)).toEqual([]);
    expect((await send(b, 'POST', '/v1/questionnaire/complete')).statusCode).toBe(409);
  });
});

describe('guards', () => {
  it('refuses every preferences route without a session', async () => {
    for (const [method, url] of [
      ['GET', '/v1/preferences'],
      ['PUT', '/v1/preferences'],
      ['GET', '/v1/answers'],
      ['PUT', '/v1/answers'],
      ['DELETE', `/v1/answers/${SOME_UUID}`],
      ['GET', '/v1/questionnaire'],
      ['POST', '/v1/questionnaire/complete'],
    ] as const) {
      const response = await app.inject({ method, url });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
      expect(errorOf(response).code).toBe('unauthenticated');
    }
  });

  it('writes no answer value, pay figure or title to the log or the audit trail', async () => {
    const user = await newUser();
    t.logger.clear();
    await send(user, 'PUT', '/v1/preferences', {
      data: preferences({ targetTitles: ['Zeppelin Pilot'] }),
      expectedVersion: null,
    });
    await putAnswerOk(
      user,
      answer(
        'compensation.current',
        {},
        {
          money: { ...AED_MONTHLY, amount: 987654 },
          allowPeriodConversion: false,
        },
      ),
    );
    await putAnswerOk(user, answer('custom', { fingerprint: 'f'.repeat(64) }, { text: 'Quokka handler' }));
    const log = t.logger.rawText();
    for (const secret of ['Zeppelin', '987654', 'Quokka']) expect(log).not.toContain(secret);
    const audit = await t.ctx.db
      .select({ type: auditEvents.type, meta: auditEvents.meta })
      .from(auditEvents)
      .where(eq(auditEvents.userId, user.userId));
    const text = JSON.stringify(audit);
    expect(audit.map((row) => row.type)).toEqual(
      expect.arrayContaining(['preferences.saved', 'answers.saved']),
    );
    for (const secret of ['Zeppelin', '987654', 'Quokka']) expect(text).not.toContain(secret);
  });
});

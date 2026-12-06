import type { AnswerRecord, MatchResult, Money, Preferences, RouteInfo } from '@jaa/contracts';
import { MatchResultSchema } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import { answer, ashaAnswers, ashaPreferences, ashaProfile, NOW } from '../profile/test-data';
import { questionnaireStatus } from '../questionnaire/status';

import type { MatchCandidate, MatchJob } from './index';
import {
  effectiveRoute,
  effectiveTitles,
  rankResults,
  RELOCATION_LOCATION_SCORE,
  routeMatchesFilter,
  scoreJob,
} from './index';

const IT_SUPPORT_DUBAI: MatchJob = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'IT Support Engineer',
  company: 'Acme Networks',
  locationText: 'Dubai, UAE',
  workMode: 'onsite',
  descriptionText:
    'You will look after a 300-person office: Microsoft 365, Active Directory and Crestron meeting rooms. We are looking for 2+ years of experience.',
  compensation: { min: 9_000, max: 12_000, currency: 'AED', period: 'month' },
};

function candidate(overrides: Partial<MatchCandidate> = {}): MatchCandidate {
  return { profile: ashaProfile(), answers: ashaAnswers(), ...overrides };
}

function prefs(
  overrides: Partial<Preferences> = {},
  rules: Partial<Preferences['hardRules']> = {},
): Preferences {
  const base = ashaPreferences(overrides);
  return { ...base, hardRules: { ...base.hardRules, ...rules } };
}

function score(job: Partial<MatchJob> = {}, who = candidate(), preferences = prefs()): MatchResult {
  return scoreJob({ ...IT_SUPPORT_DUBAI, ...job }, who, preferences, NOW);
}

/** The documented formula, recomputed from the signals of a result. */
function formula(result: MatchResult): { score: number; coverage: number } {
  let weighted = 0;
  let known = 0;
  for (const signal of Object.values(result.signals)) {
    if (!signal.known || signal.score === null) continue;
    weighted += signal.weight * signal.score;
    known += signal.weight;
  }
  return { score: known === 0 ? 0 : Math.round((1000 * weighted) / known) / 10, coverage: known / 100 };
}

function withExpected(money: Money, allowPeriodConversion = false): AnswerRecord[] {
  return [
    ...ashaAnswers().filter((r) => r.key !== 'compensation.expected'),
    answer('compensation.expected', { country: 'AE' }, { money, allowPeriodConversion }),
  ];
}

const AED_10K: Money = {
  type: 'amount',
  amount: 10_000,
  currency: 'AED',
  period: 'month',
  basis: 'gross',
  component: 'base',
};

describe('scoreJob signals and weights', () => {
  it('uses the default weights 35/25/20/15/5 and the documented formula', () => {
    const result = score();
    expect(Object.values(result.signals).map((s) => s.weight)).toEqual([35, 25, 20, 15, 5]);
    expect(result.signals.skills).toMatchObject({
      known: true,
      matched: ['Microsoft 365', 'Active Directory'],
      missing: ['Crestron'],
    });
    expect(result.signals.skills.score).toBeCloseTo(2 / 3, 10);
    expect(result.signals.title).toMatchObject({ known: true, score: 1 });
    expect(result.signals.location).toMatchObject({ known: true, score: 1 });
    expect(result.signals.experience).toMatchObject({ known: true, score: 1 });
    // Posted AED 9,000-12,000 tops out below the expected AED 15,000.
    expect(result.signals.compensation).toMatchObject({ known: true, score: 0 });
    // 100 x (35 x 2/3 + 25 + 20 + 15 + 0) / 100
    expect(result.score).toBe(83.3);
    expect(result.coverage).toBe(1);
    expect(formula(result)).toEqual({ score: result.score, coverage: result.coverage });
    expect(MatchResultSchema.safeParse(result).success).toBe(true);
  });

  it("honours the candidate's own weights", () => {
    const result = score(
      {},
      candidate(),
      prefs({ rankingWeights: { skills: 10, title: 10, location: 10, experience: 10, compensation: 60 } }),
    );
    // 100 x (10 x 2/3 + 10 + 10 + 10 + 0) / 100
    expect(result.score).toBe(36.7);
    expect(formula(result).score).toBe(result.score);
  });

  it('treats unknown compensation as neutral: the score ignores it and coverage drops by its weight', () => {
    const unknown = score({ compensation: null });
    expect(unknown.signals.compensation).toMatchObject({ known: false, score: null });
    expect(unknown.coverage).toBe(0.95);
    // 100 x (35 x 2/3 + 25 + 20 + 15) / 95
    expect(unknown.score).toBe(87.7);

    const meets = score({}, candidate({ answers: withExpected(AED_10K) }));
    const below = score();
    expect(meets.signals.compensation.score).toBe(1);
    // Neutral means: between "pay is too low" and "pay is fine" on score, lower than both on coverage.
    expect(below.score).toBeLessThan(unknown.score);
    expect(unknown.score).toBeLessThanOrEqual(meets.score);
    expect(unknown.coverage).toBeLessThan(meets.coverage);
    expect(unknown.classification).toBe('ready');
    expect(unknown.dealBreakers).toEqual([]);
  });

  it('keeps compensation unknown across currencies and across periods unless conversion is allowed', () => {
    const usd = score({ compensation: { min: 3_000, max: 4_000, currency: 'USD', period: 'month' } });
    expect(usd.signals.compensation.known).toBe(false);
    const yearly = { min: 100_000, max: 200_000, currency: 'AED', period: 'year' } as const;
    expect(score({ compensation: yearly }).signals.compensation.known).toBe(false);
    const allowed = score({ compensation: yearly }, candidate({ answers: withExpected(AED_10K, true) }));
    expect(allowed.signals.compensation).toMatchObject({ known: true, score: 1 });
    const partial = score({ compensation: { min: null, max: null, currency: 'AED', period: 'month' } });
    expect(partial.signals.compensation.known).toBe(false);
  });

  it('marks signals unknown when the posting or the candidate gives nothing to compare', () => {
    const bare = score({
      descriptionText: 'Join our friendly team.',
      locationText: null,
      compensation: null,
    });
    expect(bare.signals.skills.known).toBe(false);
    expect(bare.signals.experience.known).toBe(false);
    expect(bare.signals.location.known).toBe(false);
    expect(bare.coverage).toBe(0.25);
    expect(bare.score).toBe(100);

    const noTotal = score(
      {},
      candidate({ answers: ashaAnswers().filter((r) => r.key !== 'experience.total') }),
    );
    expect(noTotal.signals.experience.known).toBe(false);
    const nothing = scoreJob(
      { ...IT_SUPPORT_DUBAI, descriptionText: '', locationText: null, compensation: null },
      { profile: null, answers: [] },
      prefs({ targetTitles: [], locations: [] }),
      NOW,
    );
    expect(nothing).toMatchObject({ score: 0, coverage: 0, relevant: false });
  });

  it('counts only confirmed or evidence-backed skills', () => {
    const profile = ashaProfile();
    for (const skill of profile.skills) {
      skill.confirmed = false;
      skill.evidence = [];
    }
    expect(score({}, candidate({ profile })).signals.skills).toMatchObject({ score: 0, matched: [] });
    // A confirmed per-skill experience answer counts as having the skill.
    const answers = [...ashaAnswers(), answer('experience.skill', { skillId: 'crestron' }, { months: 12 })];
    expect(score({}, candidate({ profile, answers })).signals.skills.matched).toEqual(['Crestron']);
  });

  it('scores experience proportionally when the confirmed total is below the requirement', () => {
    const result = score({ descriptionText: 'Minimum 10 years of experience with Active Directory.' });
    expect(result.signals.experience.score).toBeCloseTo(78 / 120, 10);
    expect(result.signals.experience.missing).toHaveLength(1);
  });

  it('scores location 1 for a target, 0.7 for an approved relocation destination, 0 otherwise, 1 for acceptable remote', () => {
    expect(score().signals.location.score).toBe(1);
    const abuDhabi = { locationText: 'Abu Dhabi, UAE' };
    expect(score(abuDhabi).signals.location.score).toBe(0);
    const answers = [
      ...ashaAnswers(),
      answer(
        'relocation',
        { country: 'AE', city: 'Abu Dhabi' },
        { answer: 'conditional', conditions: 'Housing' },
      ),
    ];
    expect(score(abuDhabi, candidate({ answers })).signals.location.score).toBe(RELOCATION_LOCATION_SCORE);
    const declined = [
      ...ashaAnswers(),
      answer('relocation', { country: 'AE', city: 'Abu Dhabi' }, { answer: 'no', conditions: null }),
    ];
    expect(score(abuDhabi, candidate({ answers: declined })).signals.location.score).toBe(0);
    expect(score({ locationText: 'London, United Kingdom' }).signals.location.score).toBe(0);
    const remote = { locationText: 'Remote', workMode: 'remote' } as const;
    expect(score(remote).signals.location.score).toBe(0);
    expect(
      score(remote, candidate(), prefs({ workModes: ['remote', 'hybrid'] })).signals.location.score,
    ).toBe(1);
    expect(score({ locationText: 'London', city: 'Dubai', country: 'AE' }).signals.location.score).toBe(1);
  });
});

describe('relevance threshold', () => {
  const unrelated = { title: 'Pastry Chef', descriptionText: 'Bake bread and cakes every morning.' };

  it('is relevant on a close title alone', () => {
    expect(score({ descriptionText: 'A friendly office.' }).relevant).toBe(true);
    expect(
      score({ title: 'Senior IT Support Engineer', descriptionText: 'A friendly office.' }).relevant,
    ).toBe(true);
  });

  it('is not relevant with an unrelated title and no skills', () => {
    const result = score(unrelated);
    expect(result.signals.title.score).toBeLessThan(0.5);
    expect(result.relevant).toBe(false);
  });

  it('is relevant on skills only with a share of at least 0.4 and two matched skills', () => {
    expect(score({ ...unrelated, descriptionText: 'You know DNS and DHCP.' }).relevant).toBe(true);
    // One matched skill is not enough, however large its share.
    expect(score({ ...unrelated, descriptionText: 'You know DNS.' }).relevant).toBe(false);
    // Two matched out of six named is a share of 0.33.
    const diluted = score({
      ...unrelated,
      descriptionText: 'DNS, DHCP, Crestron, Extron, Biamp and Python.',
    });
    expect(diluted.signals.skills.matched).toHaveLength(2);
    expect(diluted.signals.skills.score).toBeLessThan(0.4);
    expect(diluted.relevant).toBe(false);
  });
});

describe('deal breakers and review blockers', () => {
  it('is ready when nothing is missing', () => {
    const result = score();
    expect(result).toMatchObject({
      classification: 'ready',
      dealBreakers: [],
      missingRequirements: [],
      autoEligible: false,
      autoBlockers: [],
    });
  });

  it('hard pay rule: lower pay excludes, unknown pay needs review, sufficient pay is ready', () => {
    const hard = prefs({}, { compensationMinimum: true });
    const below = score({}, candidate(), hard);
    expect(below.classification).toBe('excluded');
    expect(below.dealBreakers).toHaveLength(1);

    const unknown = score({ compensation: null }, candidate(), hard);
    expect(unknown.classification).toBe('needs_review');
    expect(unknown.missingRequirements).toHaveLength(1);
    expect(unknown.dealBreakers).toEqual([]);

    const otherCurrency = score(
      { compensation: { min: 3_000, max: 4_000, currency: 'USD', period: 'month' } },
      candidate(),
      hard,
    );
    expect(otherCurrency.classification).toBe('needs_review');

    expect(score({}, candidate({ answers: withExpected(AED_10K) }), hard).classification).toBe('ready');
    // Without the hard rule the same low pay only lowers the score.
    expect(score().classification).toBe('ready');
  });

  it('excludes companies and keywords on the exclude lists', () => {
    expect(score({}, candidate(), prefs({}, { excludeCompanies: ['acme networks'] })).classification).toBe(
      'excluded',
    );
    expect(score({}, candidate(), prefs({}, { excludeCompanies: ['Globex'] })).classification).toBe('ready');
    const keyword = score({}, candidate(), prefs({}, { excludeKeywords: ['meeting rooms'] }));
    expect(keyword.classification).toBe('excluded');
    expect(keyword.dealBreakers[0]).toContain('meeting rooms');
    // Whole words only: "port" is not in "support".
    expect(score({}, candidate(), prefs({}, { excludeKeywords: ['port'] })).classification).toBe('ready');
  });

  it('location hard rule: outside excludes, unreadable needs review', () => {
    const hard = prefs({}, { locationRequired: true });
    expect(
      score(
        { locationText: 'London, United Kingdom' },
        candidate({
          answers: [
            ...ashaAnswers(),
            answer('work_authorization', { country: 'GB' }, { answer: 'no', detail: null }),
          ],
        }),
        hard,
      ).classification,
    ).toBe('excluded');
    expect(score({ locationText: null }, candidate(), hard).classification).toBe('needs_review');
    expect(score({}, candidate(), hard).classification).toBe('ready');
    expect(score({ locationText: 'London, United Kingdom' }).dealBreakers).toEqual([]);
  });

  it('work-mode hard rule: a mode the candidate does not accept excludes, an unstated one needs review', () => {
    const hard = prefs({}, { workModeRequired: true });
    expect(score({ workMode: 'remote' }, candidate(), hard).classification).toBe('excluded');
    expect(score({ workMode: null }, candidate(), hard).classification).toBe('needs_review');
    expect(score({ workMode: 'hybrid' }, candidate(), hard).classification).toBe('ready');
    expect(score({ workMode: 'remote' }).classification).toBe('ready');
  });

  it('sponsorship rule: excluded only when the posting offers none, the candidate needs it there, and the rule is on', () => {
    const noSponsorship = {
      descriptionText: `${IT_SUPPORT_DUBAI.descriptionText} Visa sponsorship is not available for this role.`,
    };
    const hard = prefs({}, { sponsorshipUnavailableIsDealBreaker: true });
    const excluded = score(noSponsorship, candidate(), hard);
    expect(excluded.classification).toBe('excluded');
    expect(excluded.dealBreakers[0]).toContain('sponsorship');
    expect(score(noSponsorship).classification).toBe('ready');
    expect(score({}, candidate(), hard).classification).toBe('ready');
    const notNeeded = [
      ...ashaAnswers().filter((r) => r.key !== 'sponsorship_required'),
      answer('sponsorship_required', { country: 'AE' }, { answer: 'no' }),
    ];
    expect(score(noSponsorship, candidate({ answers: notNeeded }), hard).classification).toBe('ready');
    const unanswered = ashaAnswers().filter((r) => r.key !== 'sponsorship_required');
    expect(score(noSponsorship, candidate({ answers: unanswered }), hard).classification).toBe(
      'needs_review',
    );
  });

  it('needs review for questionnaire gaps, stale postings, pending duplicates and an unknown route under Easy / on-site', () => {
    const noAuth = ashaAnswers().filter((r) => r.key !== 'work_authorization');
    const gap = score({}, candidate({ answers: noAuth }));
    expect(gap.classification).toBe('needs_review');
    expect(gap.missingRequirements[0]).toContain('Work authorization');

    const questionnaire = questionnaireStatus(ashaProfile(), ashaPreferences(), noAuth, NOW);
    expect(score({}, candidate({ questionnaire })).classification).toBe('needs_review');
    const complete = questionnaireStatus(ashaProfile(), ashaPreferences(), ashaAnswers(), NOW);
    expect(score({}, candidate({ questionnaire: complete })).classification).toBe('ready');

    expect(score({ status: 'stale' }).classification).toBe('needs_review');
    expect(score({ status: 'expired' }).classification).toBe('needs_review');
    expect(score({ probableDuplicatePending: true }).classification).toBe('needs_review');

    const unknownRoute: RouteInfo = {
      type: 'unknown',
      evidence: { source: 'none', detail: 'No apply link' },
    };
    expect(score({ route: unknownRoute }).classification).toBe('ready');
    expect(score({ route: unknownRoute }, candidate({ routeFilter: 'easy_onsite' })).classification).toBe(
      'needs_review',
    );
    expect(
      score({ route: unknownRoute }, candidate(), prefs({ routeFilter: 'easy_onsite' })).classification,
    ).toBe('needs_review');
  });

  it('a deal breaker wins over review blockers and is listed first in the reasons', () => {
    const result = score(
      { status: 'stale' },
      candidate(),
      prefs({}, { excludeCompanies: ['Acme Networks'] }),
    );
    expect(result.classification).toBe('excluded');
    expect(result.reasons[0]).toBe(result.dealBreakers[0]);
  });
});

describe('determinism and ranking', () => {
  it('gives the same result for the same inputs, whatever the order of the answers', () => {
    const first = score();
    expect(score()).toEqual(first);
    expect(score({}, candidate({ answers: [...ashaAnswers()].reverse() }))).toMatchObject({
      score: first.score,
      coverage: first.coverage,
      classification: first.classification,
    });
    const inputs = { job: structuredClone(IT_SUPPORT_DUBAI), who: candidate(), preferences: prefs() };
    const copy = structuredClone(inputs);
    scoreJob(inputs.job, inputs.who, inputs.preferences, NOW);
    expect(inputs).toEqual(copy);
  });

  it('ranks by score, then coverage, then job id, independent of input order', () => {
    const entry = (
      id: string,
      s: number,
      coverage: number,
    ): { job: { id: string }; match: { score: number; coverage: number } } => ({
      job: { id },
      match: { score: s, coverage },
    });
    const items = [
      entry('c', 80, 1),
      entry('a', 80, 1),
      entry('d', 90, 0.5),
      entry('b', 80, 0.6),
      entry('e', 80, 1),
    ];
    const expected = ['d', 'a', 'c', 'e', 'b'];
    expect(rankResults(items).map((i) => i.job.id)).toEqual(expected);
    expect(rankResults([...items].reverse()).map((i) => i.job.id)).toEqual(expected);
    expect(items.map((i) => i.job.id)).toEqual(['c', 'a', 'd', 'b', 'e']);
  });
});

describe('routes and titles', () => {
  const sourceNative: RouteInfo = {
    type: 'native',
    evidence: { source: 'source_metadata', detail: 'Apply link stays on the board host' },
  };
  const external: RouteInfo = {
    type: 'external',
    evidence: { source: 'source_metadata', detail: 'Apply link leaves the board host' },
  };
  const unknown: RouteInfo = { type: 'unknown', evidence: { source: 'none', detail: 'No apply link' } };
  const verified: RouteInfo = {
    type: 'native',
    evidence: { source: 'integration_verified', detail: 'Verified integration' },
  };

  it('applies a user label over weak evidence and marks its origin', () => {
    expect(effectiveRoute(unknown, null)).toBe(unknown);
    expect(effectiveRoute({ route: unknown }, undefined)).toBe(unknown);
    const labelled = effectiveRoute(unknown, 'native');
    expect(labelled.type).toBe('native');
    expect(labelled.evidence.source).toBe('user_label');
    expect(effectiveRoute({ route: sourceNative }, 'external')).toMatchObject({
      type: 'external',
      evidence: { source: 'user_label' },
    });
  });

  it('never lets a label override or imitate an integration-verified route', () => {
    expect(effectiveRoute(verified, 'external')).toBe(verified);
    expect(effectiveRoute(external, 'native').evidence.source).not.toBe('integration_verified');
  });

  it('Easy / on-site shows native routes only; All shows everything', () => {
    expect(routeMatchesFilter(sourceNative, 'easy_onsite')).toBe(true);
    expect(routeMatchesFilter(effectiveRoute(unknown, 'native'), 'easy_onsite')).toBe(true);
    expect(routeMatchesFilter(external, 'easy_onsite')).toBe(false);
    expect(routeMatchesFilter(unknown, 'easy_onsite')).toBe(false);
    for (const route of [sourceNative, external, unknown, verified])
      expect(routeMatchesFilter(route, 'all')).toBe(true);
  });

  it('explicit target titles override suggestions; suggestions are used only when allowed', () => {
    expect(effectiveTitles(ashaPreferences(), ashaProfile())).toEqual({
      titles: ['IT Support Engineer', 'Network Engineer'],
      source: 'explicit',
    });
    const suggested = effectiveTitles(ashaPreferences({ targetTitles: [] }), ashaProfile());
    expect(suggested.source).toBe('suggested');
    expect(suggested.titles[0]).toBe('IT Support Engineer');
    expect(
      effectiveTitles(ashaPreferences({ targetTitles: [], useSuggestedTitles: false }), ashaProfile()).titles,
    ).toEqual([]);
    expect(effectiveTitles(ashaPreferences({ targetTitles: [] }), null).titles).toEqual([]);
    expect(effectiveTitles(ashaPreferences({ targetTitles: ['  '] }), null).titles).toEqual([]);
  });
});

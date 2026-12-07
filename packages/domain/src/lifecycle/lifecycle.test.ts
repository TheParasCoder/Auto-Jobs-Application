import { APPLICATION_STATUSES } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import type { JourneyFacts } from './index';
import {
  canRecordOutcome,
  followUpCutoff,
  isFollowUpDue,
  normalizeOutcomeNote,
  planJourney,
  sentAtOf,
  wholeDaysBetween,
} from './index';

const NOW = new Date('2026-12-06T12:00:00.000Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

describe('outcomes', () => {
  it('can be recorded only on a sent or applied application', () => {
    const allowed = APPLICATION_STATUSES.filter((status) => canRecordOutcome(status));
    expect(allowed).toEqual(['submitted', 'submitted_manual']);
  });

  it('take the provider acceptance as the sending time, else the candidate report', () => {
    expect(sentAtOf({ status: 'submitted', submittedAt: ago(3), manualReportedAt: null })).toEqual(ago(3));
    expect(sentAtOf({ status: 'submitted_manual', submittedAt: null, manualReportedAt: ago(5) })).toEqual(
      ago(5),
    );
    expect(sentAtOf({ status: 'draft_ready', submittedAt: null, manualReportedAt: null })).toBeNull();
  });

  it('are due for a follow-up 14 days after sending, unless one was recorded', () => {
    const base = { status: 'submitted' as const, manualReportedAt: null, outcome: null };
    expect(isFollowUpDue({ ...base, submittedAt: ago(14) }, NOW)).toBe(true);
    expect(isFollowUpDue({ ...base, submittedAt: new Date(ago(14).getTime() + 1) }, NOW)).toBe(false);
    expect(isFollowUpDue({ ...base, submittedAt: ago(30), outcome: 'no_reply' }, NOW)).toBe(false);
    expect(
      isFollowUpDue(
        { status: 'needs_review', submittedAt: null, manualReportedAt: null, outcome: null },
        NOW,
      ),
    ).toBe(false);
    expect(followUpCutoff(NOW)).toEqual(ago(14));
    expect(wholeDaysBetween(ago(15.5), NOW)).toBe(15);
    expect(wholeDaysBetween(new Date(NOW.getTime() + DAY), NOW)).toBe(0);
  });

  it('keep a note trimmed, treat an empty one as none and refuse control characters', () => {
    expect(normalizeOutcomeNote(undefined)).toEqual({ ok: true, note: null });
    expect(normalizeOutcomeNote('   ')).toEqual({ ok: true, note: null });
    expect(normalizeOutcomeNote('  Call on Monday\r\nwith HR ')).toEqual({
      ok: true,
      note: 'Call on Monday\nwith HR',
    });
    expect(normalizeOutcomeNote('bad\u0000note')).toEqual({ ok: false, reason: 'control_characters' });
  });
});

describe('planJourney', () => {
  const onboarded: JourneyFacts = {
    hasUsableCv: true,
    hasApprovedProfile: true,
    questionnaireComplete: true,
    statusCounts: {},
    guided: 0,
    preparing: 0,
    followUpsDue: 0,
    autoApplyNeedsRenewal: false,
    search: null,
  };

  it('walks the onboarding steps in order', () => {
    const none = {
      ...onboarded,
      hasUsableCv: false,
      hasApprovedProfile: false,
      questionnaireComplete: false,
    };
    expect(planJourney(none)).toEqual({ step: 'upload_cv', action: 'upload_cv', count: 0 });
    expect(planJourney({ ...none, hasUsableCv: true })).toMatchObject({
      step: 'check_details',
      action: 'check_details',
    });
    expect(planJourney({ ...onboarded, questionnaireComplete: false })).toMatchObject({
      step: 'job_wishes',
      action: 'set_job_wishes',
    });
  });

  it('starts with a search, waits for it, then points at the matches', () => {
    expect(planJourney(onboarded)).toEqual({ step: 'find_jobs', action: 'start_search', count: 0 });
    expect(planJourney({ ...onboarded, search: { status: 'running', openMatches: 0 } })).toMatchObject({
      step: 'find_jobs',
      action: 'wait_for_search',
    });
    expect(planJourney({ ...onboarded, search: { status: 'completed', openMatches: 7 } })).toEqual({
      step: 'find_jobs',
      action: 'review_matches',
      count: 7,
    });
  });

  it('puts what waits for the candidate first', () => {
    const busy: JourneyFacts = {
      ...onboarded,
      statusCounts: { unknown_outcome: 1, needs_review: 2, draft_ready: 3, submitted: 4 },
      guided: 3,
      followUpsDue: 4,
      autoApplyNeedsRenewal: true,
      preparing: 5,
      search: { status: 'completed', openMatches: 9 },
    };
    expect(planJourney(busy)).toEqual({ step: 'track', action: 'resolve_unknown', count: 1 });
    const next1 = { ...busy, statusCounts: { ...busy.statusCounts, unknown_outcome: 0 } };
    expect(planJourney(next1)).toEqual({ step: 'apply', action: 'answer_questions', count: 2 });
    const next2 = { ...next1, statusCounts: { ...next1.statusCounts, needs_review: 0 } };
    expect(planJourney(next2)).toEqual({ step: 'apply', action: 'submit_guided', count: 3 });
    const next3 = { ...next2, guided: 0 };
    expect(planJourney(next3)).toEqual({ step: 'outcome', action: 'record_outcome', count: 4 });
    const next4 = { ...next3, followUpsDue: 0 };
    expect(planJourney(next4)).toMatchObject({ step: 'find_jobs', action: 'renew_auto_apply' });
    const next5 = { ...next4, autoApplyNeedsRenewal: false };
    expect(planJourney(next5)).toEqual({ step: 'apply', action: 'wait_for_drafts', count: 5 });
    const next6 = { ...next5, preparing: 0 };
    expect(planJourney(next6)).toEqual({ step: 'find_jobs', action: 'review_matches', count: 9 });
  });

  it('suggests finding more jobs once everything is sent, from the Track step', () => {
    expect(planJourney({ ...onboarded, statusCounts: { submitted: 2, skipped: 1 } })).toEqual({
      step: 'track',
      action: 'start_search',
      count: 0,
    });
    expect(planJourney({ ...onboarded, statusCounts: { queued: 2 } })).toEqual({
      step: 'apply',
      action: 'wait_for_drafts',
      count: 2,
    });
  });
});

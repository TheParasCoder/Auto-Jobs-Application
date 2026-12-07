// The application lifecycle after sending, and the guided journey the Home screen shows. Pure: time
// is a parameter.
import { FOLLOW_UP_AFTER_DAYS, OUTCOME_STATUSES } from '@jaa/contracts/enums';
import type {
  ApplicationOutcome,
  ApplicationStatus,
  JourneyStep,
  NextActionKind,
  SearchRunStatus,
} from '@jaa/contracts/enums';

const DAY_MS = 86_400_000;

/** May an outcome be recorded for an application in this status? Only once it was sent or applied. */
export function canRecordOutcome(status: ApplicationStatus): boolean {
  return (OUTCOME_STATUSES as readonly ApplicationStatus[]).includes(status);
}

export interface SentFacts {
  status: ApplicationStatus;
  submittedAt: Date | null;
  manualReportedAt: Date | null;
}

/** When the application left: the provider's acceptance, else the candidate's own report. */
export function sentAtOf(application: SentFacts): Date | null {
  if (!canRecordOutcome(application.status)) return null;
  return application.submittedAt ?? application.manualReportedAt;
}

/** Whole days between `from` and `now` (never negative). */
export function wholeDaysBetween(from: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY_MS));
}

/** The moment before which a sent application without an outcome is due for a follow-up. */
export function followUpCutoff(now: Date): Date {
  return new Date(now.getTime() - FOLLOW_UP_AFTER_DAYS * DAY_MS);
}

/** Sent or applied at least FOLLOW_UP_AFTER_DAYS ago and nothing recorded since. */
export function isFollowUpDue(
  application: SentFacts & { outcome: ApplicationOutcome | null },
  now: Date,
): boolean {
  if (application.outcome !== null) return false;
  const sentAt = sentAtOf(application);
  return sentAt !== null && sentAt.getTime() <= followUpCutoff(now).getTime();
}

export type OutcomeNoteResult =
  { ok: true; note: string | null } | { ok: false; reason: 'control_characters' };

// Tabs and line breaks are fine in a note; every other control character is refused.
// eslint-disable-next-line no-control-regex -- the point of this pattern is to find control characters
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** A note as stored: trimmed, empty means none. Control characters (other than line breaks) are refused. */
export function normalizeOutcomeNote(note: string | null | undefined): OutcomeNoteResult {
  if (note === null || note === undefined) return { ok: true, note: null };
  if (CONTROL.test(note)) return { ok: false, reason: 'control_characters' };
  const trimmed = note.replace(/\r\n?/g, '\n').trim();
  return { ok: true, note: trimmed === '' ? null : trimmed };
}

// --- The journey ----------------------------------------------------------------------------

/** What the server knows about a candidate, reduced to what the journey needs. */
export interface JourneyFacts {
  /** A processed CV is selected as the active one. */
  hasUsableCv: boolean;
  hasApprovedProfile: boolean;
  questionnaireComplete: boolean;
  /** Applications per status (missing = 0). */
  statusCounts: Partial<Record<ApplicationStatus, number>>;
  /** Ready applications the candidate submits themselves (guided mode). */
  guided: number;
  /** Applications whose draft is still being prepared in the background. */
  preparing: number;
  /** Sent or applied applications due for "what happened?". */
  followUpsDue: number;
  /** The Auto apply switch is on but its consent no longer covers anything. */
  autoApplyNeedsRenewal: boolean;
  /** The latest search: its status and how many of its relevant matches have no application yet. */
  search: { status: SearchRunStatus; openMatches: number } | null;
}

export interface JourneyPlan {
  step: JourneyStep;
  action: NextActionKind;
  /** How many things the action is about (0 when it is not a list). */
  count: number;
}

function countOf(facts: JourneyFacts, ...statuses: ApplicationStatus[]): number {
  return statuses.reduce((sum, status) => sum + (facts.statusCounts[status] ?? 0), 0);
}

/**
 * Where the candidate stands and the ONE thing to do next. "You are here" is the step of that next
 * action, so the step indicator and the big button never disagree. Order of what comes first:
 * onboarding, then anything waiting for the candidate (an unknown delivery, open questions, ready
 * applications to submit, follow-ups), then the Auto apply consent, then waiting, then new jobs.
 */
export function planJourney(facts: JourneyFacts): JourneyPlan {
  if (!facts.hasUsableCv) return { step: 'upload_cv', action: 'upload_cv', count: 0 };
  if (!facts.hasApprovedProfile) return { step: 'check_details', action: 'check_details', count: 0 };
  if (!facts.questionnaireComplete) return { step: 'job_wishes', action: 'set_job_wishes', count: 0 };

  const unknown = countOf(facts, 'unknown_outcome');
  if (unknown > 0) return { step: 'track', action: 'resolve_unknown', count: unknown };
  const review = countOf(facts, 'needs_review');
  if (review > 0) return { step: 'apply', action: 'answer_questions', count: review };
  if (facts.guided > 0) return { step: 'apply', action: 'submit_guided', count: facts.guided };
  if (facts.followUpsDue > 0) return { step: 'outcome', action: 'record_outcome', count: facts.followUpsDue };
  if (facts.autoApplyNeedsRenewal) return { step: 'find_jobs', action: 'renew_auto_apply', count: 0 };

  const sentOrSending = countOf(
    facts,
    'submitted',
    'submitted_manual',
    'queued',
    'submitting',
    'failed_retryable',
  );
  if (facts.search !== null && (facts.search.status === 'queued' || facts.search.status === 'running')) {
    return { step: 'find_jobs', action: 'wait_for_search', count: 0 };
  }
  const sending = countOf(facts, 'queued', 'submitting', 'failed_retryable');
  if (facts.preparing + sending > 0) {
    return { step: 'apply', action: 'wait_for_drafts', count: facts.preparing + sending };
  }
  if (facts.search !== null && facts.search.openMatches > 0) {
    return { step: 'find_jobs', action: 'review_matches', count: facts.search.openMatches };
  }
  return { step: sentOrSending > 0 ? 'track' : 'find_jobs', action: 'start_search', count: 0 };
}

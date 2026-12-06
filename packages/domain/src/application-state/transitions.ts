import type { ApplicationStatus, CounterBucket } from '@jaa/contracts';
import { APPLICATION_STATUSES, STATUS_BUCKET } from '@jaa/contracts/enums';

import { DomainError } from './domain-error';

/**
 * 10-domain section 8. Anything not listed is forbidden. `submitted` (provider receipt) and
 * `submitted_manual` (candidate report) are terminal and never turn into each other.
 */
export const APPLICATION_TRANSITIONS: Readonly<Record<ApplicationStatus, readonly ApplicationStatus[]>> = {
  discovered: ['shortlisted', 'skipped'],
  shortlisted: ['draft_ready', 'needs_review', 'submitted_manual', 'skipped'],
  draft_ready: ['queued', 'needs_review', 'submitted_manual', 'skipped'],
  needs_review: ['draft_ready', 'submitted_manual', 'skipped'],
  // draft_ready: the run was stopped or cancelled before sending.
  queued: ['submitting', 'needs_review', 'draft_ready', 'skipped'],
  submitting: ['submitted', 'failed_retryable', 'failed_final', 'unknown_outcome', 'needs_review'],
  failed_retryable: ['queued', 'failed_final', 'needs_review', 'skipped'],
  // submitted: reconciliation found the receipt. queued: the provider confirms nothing was received.
  // submitted_manual / failed_final / draft_ready: the candidate decides by hand.
  unknown_outcome: ['submitted', 'queued', 'submitted_manual', 'failed_final', 'draft_ready'],
  failed_final: ['draft_ready'],
  skipped: ['shortlisted'],
  submitted: [],
  submitted_manual: [],
};

export function allowedTransitions(from: ApplicationStatus): readonly ApplicationStatus[] {
  return APPLICATION_TRANSITIONS[from];
}

export function canTransition(from: ApplicationStatus, to: ApplicationStatus): boolean {
  return APPLICATION_TRANSITIONS[from].includes(to);
}

/** Throws `DomainError('invalid_transition')` unless `from -> to` is in the table. */
export function assertTransition(from: ApplicationStatus, to: ApplicationStatus): void {
  if (canTransition(from, to)) return;
  throw new DomainError(
    'invalid_transition',
    `An application cannot go from "${statusLabel(from)}" to "${statusLabel(to)}".`,
    { from, to },
  );
}

/** The counter bucket of a status; null for statuses that only show in history. */
export function bucketOf(status: ApplicationStatus): CounterBucket | null {
  return STATUS_BUCKET[status];
}

export function isTerminal(status: ApplicationStatus): boolean {
  return APPLICATION_TRANSITIONS[status].length === 0;
}

/** True while a request to the provider may be on the wire or its result is not known yet. */
export function isInFlight(status: ApplicationStatus): boolean {
  return status === 'submitting' || status === 'unknown_outcome';
}

const STATUS_LABELS: Readonly<Record<ApplicationStatus, string>> = {
  discovered: 'Discovered',
  shortlisted: 'Shortlisted',
  draft_ready: 'Ready',
  needs_review: 'Needs review',
  queued: 'Queued',
  submitting: 'Submitting',
  submitted: 'Submitted (confirmed by the employer system)',
  submitted_manual: 'Reported as applied by you',
  skipped: 'Skipped',
  failed_retryable: 'Failed, will retry',
  failed_final: 'Failed',
  unknown_outcome: 'Outcome unknown',
};

export function statusLabel(status: ApplicationStatus): string {
  return STATUS_LABELS[status];
}

export function isApplicationStatus(value: string): value is ApplicationStatus {
  return (APPLICATION_STATUSES as readonly string[]).includes(value);
}

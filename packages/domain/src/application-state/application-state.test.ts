import type { ApplicationStatus } from '@jaa/contracts';
import { APPLICATION_STATUSES, BUCKET_STATUSES, COUNTER_BUCKETS } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import {
  allowedTransitions,
  assertTransition,
  bucketOf,
  canTransition,
  DomainError,
  isApplicationStatus,
  isDomainError,
  isInFlight,
  isTerminal,
  statusLabel,
} from './index';

// Written out independently of the implementation: this is section 8 of the domain spec.
const ALLOWED: readonly (readonly [ApplicationStatus, ApplicationStatus])[] = [
  ['discovered', 'shortlisted'],
  ['discovered', 'skipped'],
  ['shortlisted', 'draft_ready'],
  ['shortlisted', 'needs_review'],
  ['shortlisted', 'submitted_manual'],
  ['shortlisted', 'skipped'],
  ['draft_ready', 'queued'],
  ['draft_ready', 'needs_review'],
  ['draft_ready', 'submitted_manual'],
  ['draft_ready', 'skipped'],
  ['needs_review', 'draft_ready'],
  ['needs_review', 'submitted_manual'],
  ['needs_review', 'skipped'],
  ['queued', 'submitting'],
  ['queued', 'needs_review'],
  ['queued', 'draft_ready'],
  ['queued', 'skipped'],
  ['submitting', 'submitted'],
  ['submitting', 'failed_retryable'],
  ['submitting', 'failed_final'],
  ['submitting', 'unknown_outcome'],
  ['submitting', 'needs_review'],
  ['failed_retryable', 'queued'],
  ['failed_retryable', 'failed_final'],
  ['failed_retryable', 'needs_review'],
  ['failed_retryable', 'skipped'],
  ['unknown_outcome', 'submitted'],
  ['unknown_outcome', 'queued'],
  ['unknown_outcome', 'submitted_manual'],
  ['unknown_outcome', 'failed_final'],
  ['unknown_outcome', 'draft_ready'],
  ['failed_final', 'draft_ready'],
  ['skipped', 'shortlisted'],
];

describe('application state machine', () => {
  it.each(ALLOWED)('allows %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    expect(() => {
      assertTransition(from, to);
    }).not.toThrow();
  });

  it('forbids every pair that is not in the table', () => {
    const allowed = new Set(ALLOWED.map(([from, to]) => `${from}>${to}`));
    let forbidden = 0;
    for (const from of APPLICATION_STATUSES) {
      for (const to of APPLICATION_STATUSES) {
        if (allowed.has(`${from}>${to}`)) continue;
        forbidden += 1;
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(false);
      }
    }
    expect(forbidden).toBe(APPLICATION_STATUSES.length ** 2 - ALLOWED.length);
  });

  it.each([
    ['submitted', 'draft_ready'],
    ['submitted', 'submitted_manual'],
    ['submitted_manual', 'submitted'],
    ['discovered', 'queued'],
    ['draft_ready', 'submitting'],
    ['draft_ready', 'submitted'],
    ['queued', 'submitted'],
    ['needs_review', 'queued'],
    ['unknown_outcome', 'submitting'],
    ['submitting', 'queued'],
    ['skipped', 'draft_ready'],
    ['failed_final', 'queued'],
    ['queued', 'queued'],
  ] as const)('rejects %s -> %s with a typed error', (from, to) => {
    let thrown: unknown;
    try {
      assertTransition(from, to);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DomainError);
    expect(isDomainError(thrown)).toBe(true);
    expect((thrown as DomainError).code).toBe('invalid_transition');
    expect((thrown as DomainError).details).toEqual({ from, to });
  });

  it('never sends a second time without reconciliation: submitting and unknown_outcome cannot return to submitting', () => {
    expect(canTransition('unknown_outcome', 'submitting')).toBe(false);
    expect(canTransition('submitting', 'submitting')).toBe(false);
    expect(isInFlight('submitting')).toBe(true);
    expect(isInFlight('unknown_outcome')).toBe(true);
    expect(isInFlight('queued')).toBe(false);
  });

  it('has exactly two terminal statuses and keeps them distinct', () => {
    expect(APPLICATION_STATUSES.filter(isTerminal)).toEqual(['submitted', 'submitted_manual']);
    expect(allowedTransitions('submitted')).toEqual([]);
    expect(statusLabel('submitted')).not.toBe(statusLabel('submitted_manual'));
  });

  it('puts every status in at most one counter bucket, and the buckets partition the counted statuses', () => {
    const counted = COUNTER_BUCKETS.flatMap((bucket) => BUCKET_STATUSES[bucket]);
    expect(new Set(counted).size).toBe(counted.length);
    for (const status of APPLICATION_STATUSES) {
      const bucket = bucketOf(status);
      const containing = COUNTER_BUCKETS.filter((b) => BUCKET_STATUSES[b].includes(status));
      expect(containing).toEqual(bucket === null ? [] : [bucket]);
    }
    expect(bucketOf('needs_review')).toBe('needs_review');
    expect(bucketOf('unknown_outcome')).toBe('needs_review');
    expect(bucketOf('draft_ready')).toBe('ready');
    expect(bucketOf('queued')).toBe('in_progress');
    expect(bucketOf('submitting')).toBe('in_progress');
    expect(bucketOf('failed_retryable')).toBe('in_progress');
    expect(bucketOf('submitted')).toBe('confirmed_submitted');
    expect(bucketOf('submitted_manual')).toBe('manually_reported');
    for (const status of ['discovered', 'shortlisted', 'skipped', 'failed_final'] as const) {
      expect(bucketOf(status)).toBeNull();
    }
  });

  it('labels every status and recognises status strings', () => {
    for (const status of APPLICATION_STATUSES) expect(statusLabel(status)).not.toBe('');
    expect(isApplicationStatus('queued')).toBe(true);
    expect(isApplicationStatus('sent')).toBe(false);
  });
});

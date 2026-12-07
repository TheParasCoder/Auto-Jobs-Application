import type { ApplicationStatus, CvAssetStatus, JobStatus, RouteInfo } from '@jaa/contracts';

import type { CapabilityDenyReason, CapabilityEvaluation } from './capability';

export const AUTO_BLOCKERS = [
  'status_not_draft_ready',
  'route_not_verified',
  'submit_not_allowed',
  'read_questions_not_allowed',
  'reconcile_not_allowed',
  'job_not_active',
  'job_not_fresh',
  'draft_missing',
  'answers_need_review',
  'cv_not_selected',
  'cv_not_parsed',
  'already_submitted',
  'already_reported_manually',
] as const;
export type AutoBlocker = (typeof AUTO_BLOCKERS)[number];

/** Every fact auto-submit eligibility depends on; the caller gathers them, this module only decides. */
export interface AutoEligibilityInput {
  status: ApplicationStatus;
  /** The route from source metadata or the integration. A candidate's own label is never passed here. */
  route: RouteInfo;
  /** `evaluateCapability` results for the job's provider and tenant. */
  capabilities: {
    submit: CapabilityEvaluation;
    readQuestions: CapabilityEvaluation;
    reconcile: CapabilityEvaluation;
  };
  job: { status: JobStatus; /** Seen within the freshness window. */ fresh: boolean };
  /** The current draft; null when none was prepared. */
  draft: { requiredNeedsReview: number } | null;
  /** The CV selected for the draft; null when none is selected. */
  cv: { status: CvAssetStatus } | null;
  /** A provider receipt exists for (user, canonical job). */
  hasReceipt: boolean;
  /** A manual report exists for (user, canonical job). */
  hasManualReport: boolean;
}

export interface AutoEligibilityResult {
  eligible: boolean;
  /** Typed codes, in a fixed order. Assignable to the contract's `AutoEligibility.blockers`. */
  blockers: AutoBlocker[];
  /** Why the policy refused, for the capability blockers above. */
  policyReasons: CapabilityDenyReason[];
}

/** Only a route the integration itself verified may enter auto-submit; "easy" labels never do. */
export function isRouteVerified(route: RouteInfo): boolean {
  return route.evidence.source === 'integration_verified' && route.type === 'native';
}

/** 10-domain section 9. Eligibility comes from these facts only, never from the match score. */
export function autoEligibility(input: AutoEligibilityInput): AutoEligibilityResult {
  const blockers: AutoBlocker[] = [];
  const policyReasons: CapabilityDenyReason[] = [];
  const check = (decision: CapabilityEvaluation, blocker: AutoBlocker): void => {
    if (decision.allowed) return;
    blockers.push(blocker);
    if (!policyReasons.includes(decision.reason)) policyReasons.push(decision.reason);
  };

  if (input.status !== 'draft_ready') blockers.push('status_not_draft_ready');
  if (!isRouteVerified(input.route)) blockers.push('route_not_verified');
  check(input.capabilities.submit, 'submit_not_allowed');
  check(input.capabilities.readQuestions, 'read_questions_not_allowed');
  check(input.capabilities.reconcile, 'reconcile_not_allowed');
  if (input.job.status !== 'active') blockers.push('job_not_active');
  else if (!input.job.fresh) blockers.push('job_not_fresh');
  if (input.draft === null) blockers.push('draft_missing');
  else if (input.draft.requiredNeedsReview > 0) blockers.push('answers_need_review');
  if (input.cv === null) blockers.push('cv_not_selected');
  else if (input.cv.status !== 'parsed') blockers.push('cv_not_parsed');
  if (input.hasReceipt) blockers.push('already_submitted');
  if (input.hasManualReport) blockers.push('already_reported_manually');

  return { eligible: blockers.length === 0, blockers, policyReasons };
}

const BLOCKER_TEXT: Readonly<Record<AutoBlocker, string>> = {
  // Shown to candidates as they are: plain words, no technical terms.
  status_not_draft_ready: 'The application is not ready yet.',
  route_not_verified: 'We cannot send to this job site for you.',
  submit_not_allowed: 'This employer does not allow automatic sending.',
  read_questions_not_allowed: 'This employer does not let us read its form.',
  reconcile_not_allowed: 'This employer does not let us check that it arrived.',
  job_not_active: 'The job is no longer open.',
  job_not_fresh: 'We have not seen this job recently. It may be closed.',
  draft_missing: 'We have not read this employer’s own form yet.',
  answers_need_review: 'Some questions need your answer first.',
  cv_not_selected: 'No CV is chosen.',
  cv_not_parsed: 'Your CV is not ready yet.',
  already_submitted: 'This application was already sent.',
  already_reported_manually: 'You already applied to this job yourself.',
};

export function describeAutoBlocker(blocker: AutoBlocker): string {
  return BLOCKER_TEXT[blocker];
}

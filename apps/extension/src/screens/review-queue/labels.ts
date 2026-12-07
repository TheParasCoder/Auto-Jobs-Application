// Plain-language text for every code the Review Queue and History screens show. The maps are typed
// against the contracts unions, so a new status or reason fails the typecheck until it has a label.
// Status is never conveyed by colour alone: every badge carries one of these labels.
import type {
  ApplicationStatus,
  CounterBucket,
  EmploymentType,
  EventType,
  JobStatus,
  JobSummary,
  PayPeriod,
  QuestionUnit,
  ReconcileResolution,
  ReviewReason,
  RouteEvidenceSource,
  RouteType,
  RunItemState,
  RunStatus,
  Sensitivity,
  WorkMode,
} from '@jaa/contracts';
import type { Tone } from '../../components';
import { formatMoney, formatMoneyRange } from '../../lib/format';

export interface Presentation {
  label: string;
  tone: Tone;
}

/**
 * The one current status of an application, in the plain track words: Preparing, Needs your answer,
 * Ready, Sending, Sent (confirmed by employer), Applied by you, Could not send. "Sent (confirmed by
 * employer)" and "Applied by you" must never look alike: different words, tone and glyph.
 * A saved job without a draft is "Saved" until something prepares it (the server does not say
 * whether a background preparation is waiting).
 */
export const STATUS_PRESENTATION: Readonly<Record<ApplicationStatus, Presentation>> = {
  discovered: { label: 'Saved', tone: 'neutral' },
  shortlisted: { label: 'Saved', tone: 'neutral' },
  draft_ready: { label: 'Ready', tone: 'info' },
  needs_review: { label: 'Needs your answer', tone: 'warning' },
  queued: { label: 'Sending', tone: 'info' },
  submitting: { label: 'Sending', tone: 'info' },
  submitted: { label: 'Sent (confirmed by employer)', tone: 'success' },
  submitted_manual: { label: 'Applied by you', tone: 'neutral' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  failed_retryable: { label: 'Sending', tone: 'warning' },
  failed_final: { label: 'Could not send', tone: 'danger' },
  unknown_outcome: { label: 'Could not send', tone: 'warning' },
};

/** Shown for an application that the Auto apply switch put on the list and that has no draft yet. */
export const PREPARING: Presentation = { label: 'Preparing', tone: 'info' };

/**
 * The track status of one application. A saved job is "Preparing" when it was put on the list while
 * the Auto apply switch was on (the switch prepares what it saves); otherwise its status word.
 */
export function trackStatus(
  application: { status: ApplicationStatus; createdAt: string },
  autoApplyOnSince: string | null,
): Presentation {
  if (
    autoApplyOnSince !== null &&
    (application.status === 'shortlisted' || application.status === 'discovered') &&
    Date.parse(application.createdAt) >= Date.parse(autoApplyOnSince)
  ) {
    return PREPARING;
  }
  return STATUS_PRESENTATION[application.status];
}

export const BUCKET_LABEL: Readonly<Record<CounterBucket, string>> = {
  needs_review: 'Needs your answer',
  ready: 'Ready',
  in_progress: 'Sending',
  confirmed_submitted: 'Sent (confirmed by employer)',
  manually_reported: 'Applied by you',
};

export const ROUTE_LABEL: Readonly<Record<RouteType, string>> = {
  native: 'Quick apply',
  external: 'Apply on the company site',
  unknown: 'Apply on the job page',
};

export const ROUTE_EVIDENCE_LABEL: Readonly<Record<RouteEvidenceSource, string>> = {
  source_metadata: 'Seen on the job listing',
  user_label: 'You said so',
  integration_verified: 'Checked with the employer',
  none: 'Not known',
};

/** The green tick is kept for things an employer's system confirmed; a route never gets it. */
export const ROUTE_TONE: Readonly<Record<RouteType, Tone>> = {
  native: 'info',
  external: 'neutral',
  unknown: 'neutral',
};

export const JOB_STATUS_NOTE: Readonly<Record<JobStatus, string | null>> = {
  active: null,
  stale: 'We have not seen this job for a while. It may be closed.',
  expired: 'This job has closed. You cannot apply to it any more.',
};

export const WORK_MODE_LABEL: Readonly<Record<WorkMode, string>> = {
  remote: 'Remote',
  hybrid: 'Hybrid',
  onsite: 'On site',
};

export const EMPLOYMENT_TYPE_LABEL: Readonly<Record<EmploymentType, string>> = {
  full_time: 'Full time',
  part_time: 'Part time',
  contract: 'Contract',
  temporary: 'Temporary',
  internship: 'Internship',
  freelance: 'Freelance',
};

const PERIOD_LABEL: Readonly<Record<PayPeriod, string>> = {
  hour: 'per hour',
  day: 'per day',
  week: 'per week',
  month: 'per month',
  year: 'per year',
};

/** Why a question was not answered for you, in a short sentence a candidate can act on. */
export const REVIEW_REASON_TEXT: Readonly<Record<ReviewReason, string>> = {
  missing_answer: 'We do not have an answer for this yet.',
  unknown_semantics: 'We could not understand this question. Please answer it.',
  unit_mismatch: 'It asks in a different unit than your saved answer.',
  currency_mismatch: 'The currency may not match your saved answer. We never convert money.',
  basis_unspecified: 'It does not say gross or net, base or total.',
  basis_mismatch: 'It asks for a different kind of pay (gross, net, base or total).',
  kind_mismatch: 'It asks about a different pay (current or expected).',
  ambiguous_range: 'Your saved answer is a range. This needs one number.',
  sensitive_confirmation_required: 'A personal question. Please answer it yourself each time.',
  withheld: 'You chose "prefer not to say". Decide for this job.',
  answer_expired: 'Your saved answer is old. Please check it again.',
  reuse_not_permitted: 'You asked us to check with you first.',
  condition_unmet: 'Your saved answer has conditions. Check they fit this job.',
  long_answer_review: 'Long answers are never sent without your OK.',
  value_not_in_options: 'Your saved answer does not match the choices here.',
  profile_field_missing: 'Your profile has nothing for this yet.',
  cv_not_selected: 'Choose a CV for this application first.',
};

/** Personal questions: always answered by the candidate, never saved for reuse. */
export const SENSITIVITY_LABEL: Readonly<Record<Sensitivity, string | null>> = {
  none: null,
  legal_declaration: 'Legal statement',
  background_check: 'Background check',
  self_identification: 'About you',
  work_authorization_attestation: 'Right to work',
  sponsorship_attestation: 'Visa sponsorship',
  terms: 'Terms and conditions',
};

export const RUN_STATUS_PRESENTATION: Readonly<Record<RunStatus, Presentation>> = {
  active: { label: 'Sending', tone: 'info' },
  paused: { label: 'Paused', tone: 'warning' },
  stopping: { label: 'Stopping', tone: 'warning' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  completed: { label: 'Finished', tone: 'success' },
  expired: { label: 'Permission ended', tone: 'danger' },
};

export const RUN_ITEM_PRESENTATION: Readonly<Record<RunItemState, Presentation>> = {
  pending: { label: 'Waiting', tone: 'neutral' },
  in_flight: { label: 'Sending now', tone: 'info' },
  done: { label: 'Confirmed by employer', tone: 'success' },
  review: { label: 'Needs you', tone: 'warning' },
  cancelled: { label: 'Not sent (stopped)', tone: 'neutral' },
  failed: { label: 'Could not send', tone: 'danger' },
};

export const EVENT_LABEL: Readonly<Record<EventType, string>> = {
  status_changed: 'Status changed',
  draft_prepared: 'Application prepared',
  answer_confirmed: 'You answered a question',
  handoff_opened: 'Job page opened',
  manual_reported: 'You said you sent it',
  manual_reconciled: 'You said what happened',
  preflight_blocked: 'Stopped by a safety check',
  attempt_prepared: 'Getting ready to send',
  attempt_sending: 'Sending to the employer',
  attempt_accepted: 'Accepted by the employer',
  attempt_rejected: 'Refused by the employer',
  attempt_not_sent: 'Not sent',
  attempt_ambiguous: 'No clear answer from the employer',
  reconcile_scheduled: 'We will check if it arrived',
  reconcile_accepted: 'Checked: it arrived',
  reconcile_not_found: 'Checked: it did not arrive',
  reconcile_unavailable: 'Could not check if it arrived',
  receipt_stored: 'Receipt saved',
  run_item_queued: 'Added to automatic sending',
  run_item_cancelled: 'Removed from automatic sending',
  outcome_recorded: 'You said what happened next',
  run_started: 'Sending started',
  run_paused: 'Sending paused',
  run_resumed: 'Sending resumed',
  run_stopping: 'Sending stopping',
  run_stopped: 'Sending stopped',
  run_completed: 'Sending finished',
  run_expired: 'Your permission ended',
  run_cap_reached: 'Sending limit reached',
};

export const RECONCILE_CHOICES: readonly {
  resolution: ReconcileResolution;
  label: string;
  hint: string;
}[] = [
  {
    resolution: 'confirmed_received',
    label: 'It arrived: the employer confirmed it',
    hint: 'We mark it as sent by you.',
  },
  {
    resolution: 'not_received_retry',
    label: 'It did not arrive: get it ready again',
    hint: 'It goes back to your to-do list.',
  },
  {
    resolution: 'not_received_final',
    label: 'It did not arrive: do not try again',
    hint: 'We mark it as not sent. Nothing more is sent.',
  },
];

/** Known reason codes (status reasons, blockers, event details). Unknown codes are shown readably. */
const CODE_TEXT: Readonly<Record<string, string>> = {
  form_changed: 'The application form changed after this was prepared. Prepare it again.',
  posting_changed: 'The job posting changed after this was prepared. Prepare it again.',
  job_expired: 'The job posting has expired.',
  job_stale: 'The job posting has not been seen recently and may have closed.',
  grant_missing: 'This employer does not allow automatic sending.',
  grant_expired: 'This employer no longer allows automatic sending.',
  grant_revoked: 'This employer no longer allows automatic sending.',
  kill_switch_engaged: 'Automatic sending is switched off for now.',
  feature_disabled: 'Automatic sending is not available yet.',
  consent_required: 'Your permission is needed first.',
  consent_expired: 'Your permission ended.',
  cap_exceeded: 'The sending limit was reached.',
  duplicate_application: 'You already applied to this job.',
  run_expired: 'The run expired.',
  run_not_active: 'The run is not active.',
  validation_failed: 'The employer did not accept one of the answers.',
  job_closed: 'The employer has closed this job.',
  unauthorized: 'The employer refused the request.',
  rate_limited: 'The employer asked us to wait a little.',
  timeout: 'The employer did not answer in time.',
  connection_lost: 'The connection was lost while sending.',
  no_acceptance_signal: 'The employer answered, but did not confirm the application.',
  malformed_response: 'We could not understand the employer’s answer.',
  cv_not_selected: 'No CV is selected.',
  missing_answer: 'A required answer is missing.',
};

/** Text for a machine code from the server; an unknown code is shown with spaces instead of underscores. */
export function codeText(code: string): string {
  const known = CODE_TEXT[code] ?? (REVIEW_REASON_TEXT as Readonly<Record<string, string>>)[code];
  if (known !== undefined) return known;
  // A sentence from the server (blockers are plain text) is shown as it is.
  if (code.includes(' ')) return code;
  const words = code.replaceAll('_', ' ').trim();
  return words === '' ? code : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** "AED 12,000 – AED 15,000 per month"; null when the posting states no pay. The code is always shown. */
export function compensationText(compensation: JobSummary['compensation']): string | null {
  if (compensation === null) return null;
  const { min, max, currency, period } = compensation;
  if (currency === null || (min === null && max === null)) return null;
  const amount =
    min !== null && max !== null
      ? formatMoneyRange(min, max, currency)
      : min !== null
        ? `From ${formatMoney(min, currency)}`
        : `Up to ${formatMoney(max ?? 0, currency)}`;
  return period === null ? amount : `${amount} ${PERIOD_LABEL[period]}`;
}

/** The unit a question asks for, always spelled out: "AED per month, gross, base pay". */
export function unitText(unit: QuestionUnit | undefined): string | null {
  if (unit === undefined) return null;
  const parts: string[] = [];
  const money = [unit.currency, unit.period === undefined ? undefined : PERIOD_LABEL[unit.period]]
    .filter((part) => part !== undefined)
    .join(' ');
  if (money !== '') parts.push(money);
  if (unit.scale !== undefined && unit.scale !== 'unit') parts.push(`in ${unit.scale}`);
  if (unit.basis !== undefined) parts.push(unit.basis);
  if (unit.component !== undefined) parts.push(unit.component === 'base' ? 'base pay' : 'total pay');
  if (unit.kind !== undefined) parts.push(unit.kind === 'current' ? 'current pay' : 'expected pay');
  if (unit.timeUnit !== undefined) parts.push(unit.timeUnit);
  return parts.length === 0 ? null : parts.join(', ');
}

export function jobPlace(job: JobSummary): string | null {
  const place =
    job.locationText ?? ([job.city, job.country].filter((part) => part !== null).join(', ') || null);
  const mode = job.workMode === null ? null : WORK_MODE_LABEL[job.workMode];
  const parts = [place, mode].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(' · ');
}

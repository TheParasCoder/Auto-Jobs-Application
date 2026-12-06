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

/** The one current status of an application. "Confirmed" and "your report" must never look alike. */
export const STATUS_PRESENTATION: Readonly<Record<ApplicationStatus, Presentation>> = {
  discovered: { label: 'Found', tone: 'neutral' },
  shortlisted: { label: 'Saved, not prepared yet', tone: 'neutral' },
  draft_ready: { label: 'Ready', tone: 'info' },
  needs_review: { label: 'Needs review', tone: 'warning' },
  queued: { label: 'Queued for Auto Apply', tone: 'info' },
  submitting: { label: 'Sending, awaiting confirmation', tone: 'info' },
  submitted: { label: 'Confirmed submitted', tone: 'success' },
  submitted_manual: { label: 'Submitted manually (your report)', tone: 'neutral' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  failed_retryable: { label: 'Not sent yet, will retry', tone: 'warning' },
  failed_final: { label: 'Failed', tone: 'danger' },
  unknown_outcome: { label: 'Outcome unknown, needs your check', tone: 'warning' },
};

export const BUCKET_LABEL: Readonly<Record<CounterBucket, string>> = {
  needs_review: 'Needs review',
  ready: 'Ready',
  in_progress: 'In progress',
  confirmed_submitted: 'Confirmed submitted',
  manually_reported: 'Submitted manually (your report)',
};

export const ROUTE_LABEL: Readonly<Record<RouteType, string>> = {
  native: 'Easy / on-site apply',
  external: 'External application',
  unknown: 'Application type unknown',
};

export const ROUTE_EVIDENCE_LABEL: Readonly<Record<RouteEvidenceSource, string>> = {
  source_metadata: 'from the job source',
  user_label: 'your own label',
  integration_verified: 'verified by the integration',
  none: 'no evidence',
};

/** The green tick is kept for things an employer's system confirmed; a route never gets it. */
export const ROUTE_TONE: Readonly<Record<RouteType, Tone>> = {
  native: 'info',
  external: 'neutral',
  unknown: 'neutral',
};

export const JOB_STATUS_NOTE: Readonly<Record<JobStatus, string | null>> = {
  active: null,
  stale: 'This posting has not been seen in the source recently. It may have closed.',
  expired: 'This posting has expired. It can no longer be opened or sent from here.',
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

/** Why a question was not answered automatically, in words a candidate can act on. */
export const REVIEW_REASON_TEXT: Readonly<Record<ReviewReason, string>> = {
  missing_answer: 'You have not given an answer to this yet.',
  unknown_semantics: 'We could not tell what this question asks, so nothing was filled in.',
  unit_mismatch: 'The question asks for a different time period or unit than your saved answer.',
  currency_mismatch:
    'The question asks for a different currency than your saved answer. Amounts are never converted between currencies.',
  basis_unspecified:
    'The question does not say whether it means gross or net, or base or total pay, so your saved answer was not used.',
  basis_mismatch:
    'The question asks for a different basis (gross or net, base or total) than your saved answer.',
  kind_mismatch:
    'The question asks about a different pay figure (current or expected) than your saved answer.',
  ambiguous_range: 'Your saved answer is a range, but this question needs one number.',
  sensitive_confirmation_required:
    'This is a sensitive question. You must answer it yourself for each application.',
  withheld: 'You chose "prefer not to say" for this. Decide what to do for this application.',
  answer_expired: 'Your saved answer has expired. Please confirm it again.',
  reuse_not_permitted: 'Your saved answer is not allowed to be reused without asking you.',
  condition_unmet: 'Your saved answer has conditions. Decide whether they are met for this job.',
  long_answer_review: 'Long answers are never sent without your approval. Review the text first.',
  value_not_in_options: 'Your saved answer does not match exactly one of the choices offered.',
  profile_field_missing: 'Your approved profile has no value for this.',
  cv_not_selected: 'No CV is selected for this application.',
};

export const SENSITIVITY_LABEL: Readonly<Record<Sensitivity, string | null>> = {
  none: null,
  legal_declaration: 'Legal declaration',
  background_check: 'Background check',
  self_identification: 'Self-identification',
  work_authorization_attestation: 'Work authorisation statement',
  sponsorship_attestation: 'Sponsorship statement',
  terms: 'Terms and conditions',
};

export const RUN_STATUS_PRESENTATION: Readonly<Record<RunStatus, Presentation>> = {
  active: { label: 'Running', tone: 'info' },
  paused: { label: 'Paused', tone: 'warning' },
  stopping: { label: 'Stopping', tone: 'warning' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  completed: { label: 'Finished', tone: 'success' },
  expired: { label: 'Consent expired', tone: 'danger' },
};

export const RUN_ITEM_PRESENTATION: Readonly<Record<RunItemState, Presentation>> = {
  pending: { label: 'Waiting', tone: 'neutral' },
  in_flight: { label: 'Sending now', tone: 'info' },
  done: { label: 'Confirmed submitted', tone: 'success' },
  review: { label: 'Needs your review', tone: 'warning' },
  cancelled: { label: 'Not sent (cancelled)', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'danger' },
};

export const EVENT_LABEL: Readonly<Record<EventType, string>> = {
  status_changed: 'Status changed',
  draft_prepared: 'Application prepared',
  answer_confirmed: 'Answer confirmed by you',
  handoff_opened: 'Application page opened',
  manual_reported: 'You reported it as submitted',
  manual_reconciled: 'You settled the unknown outcome',
  preflight_blocked: 'Stopped by a safety check before sending',
  attempt_prepared: 'Sending prepared',
  attempt_sending: 'Sending to the employer',
  attempt_accepted: 'Accepted by the employer',
  attempt_rejected: 'Rejected by the employer',
  attempt_not_sent: 'Not sent (nothing left this service)',
  attempt_ambiguous: 'No clear answer from the employer',
  reconcile_scheduled: 'Outcome check scheduled',
  reconcile_accepted: 'Outcome check: it was received',
  reconcile_not_found: 'Outcome check: it was not received',
  reconcile_unavailable: 'Outcome check not available',
  receipt_stored: 'Receipt stored',
  run_item_queued: 'Added to the Auto Apply run',
  run_item_cancelled: 'Removed from the Auto Apply run',
  run_started: 'Run started',
  run_paused: 'Run paused',
  run_resumed: 'Run resumed',
  run_stopping: 'Run stopping',
  run_stopped: 'Run stopped',
  run_completed: 'Run finished',
  run_expired: 'Run consent expired',
  run_cap_reached: 'Sending limit reached',
};

export const RECONCILE_CHOICES: readonly {
  resolution: ReconcileResolution;
  label: string;
  hint: string;
}[] = [
  {
    resolution: 'confirmed_received',
    label: 'It arrived: I have a confirmation from the employer',
    hint: 'Recorded as submitted manually (your report).',
  },
  {
    resolution: 'not_received_retry',
    label: 'It did not arrive: prepare it again',
    hint: 'Goes back to Ready so it can be sent again.',
  },
  {
    resolution: 'not_received_final',
    label: 'It did not arrive: do not try again',
    hint: 'Marked as failed. Nothing more is sent.',
  },
];

/** Known reason codes (status reasons, blockers, event details). Unknown codes are shown readably. */
const CODE_TEXT: Readonly<Record<string, string>> = {
  form_changed: 'The application form changed after this was prepared. Prepare it again.',
  posting_changed: 'The job posting changed after this was prepared. Prepare it again.',
  job_expired: 'The job posting has expired.',
  job_stale: 'The job posting has not been seen recently and may have closed.',
  grant_missing: 'This employer has not approved automatic applications.',
  grant_expired: 'The approval for automatic applications to this employer has expired.',
  grant_revoked: 'The approval for automatic applications to this employer was withdrawn.',
  kill_switch_engaged: 'Automatic sending is switched off by the service operator.',
  feature_disabled: 'Automatic sending is not enabled on this service.',
  consent_required: 'Your consent for this run is needed.',
  consent_expired: 'Your consent for the run expired.',
  cap_exceeded: 'The sending limit was reached.',
  duplicate_application: 'You already applied to this job.',
  run_expired: 'The run expired.',
  run_not_active: 'The run is not active.',
  validation_failed: 'The employer did not accept one of the answers.',
  job_closed: 'The employer has closed this job.',
  unauthorized: 'The employer refused the request.',
  rate_limited: 'The employer asked us to slow down.',
  timeout: 'The employer did not answer in time.',
  connection_lost: 'The connection was lost while sending.',
  no_acceptance_signal: 'The employer answered, but did not confirm the application.',
  malformed_response: 'The employer sent an answer that could not be understood.',
  cv_not_selected: 'No CV is selected.',
  missing_answer: 'A required answer is missing.',
};

/** Text for a machine code from the server; an unknown code is shown with spaces instead of underscores. */
export function codeText(code: string): string {
  const known = CODE_TEXT[code];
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

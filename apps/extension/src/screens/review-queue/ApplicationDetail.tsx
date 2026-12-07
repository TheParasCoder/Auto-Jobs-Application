// One application as a clean checklist: your CV, your answers (each with Copy), the questions that
// wait for you, then "Open application page" and "I have applied". Rarely needed things (profile
// details to copy, the checklist, automatic sending, skip) sit behind "More options".
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ApplicationDetail, ApplicationStatus, ReconcileResolution } from '@jaa/contracts';
import {
  Badge,
  Banner,
  Button,
  Card,
  Dialog,
  Disclosure as MoreOptions,
  ErrorState,
  errorMessage,
  Icon,
  Skeleton,
} from '../../components';
import { newIdempotencyKey } from '../../lib/api-client';
import { formatDateTime, formatNumber } from '../../lib/format';
import { announce } from '../../state/announce';
import { useApiMutation, useApiQuery } from '../../state/api';
import { useShell } from '../../state/shell';
import { OutcomeButtons } from './outcome';
import { refreshApplicationViews } from './cache';
import { CvSection } from './CvSection';
import { Destination } from './Destination';
import { Disclosure } from './Disclosure';
import { JobFacts } from './JobSummaryBlock';
import { codeText, JOB_STATUS_NOTE, RECONCILE_CHOICES, STATUS_PRESENTATION } from './labels';
import { ProfileKit } from './ProfileKit';
import { QuestionItem } from './QuestionItem';

const CAN_PREPARE: readonly ApplicationStatus[] = [
  'shortlisted',
  'draft_ready',
  'needs_review',
  'failed_final',
];
const CAN_EDIT: readonly ApplicationStatus[] = ['draft_ready', 'needs_review'];
export const CAN_REPORT: readonly ApplicationStatus[] = ['shortlisted', 'draft_ready', 'needs_review'];
const CAN_SKIP: readonly ApplicationStatus[] = [
  'discovered',
  'shortlisted',
  'draft_ready',
  'needs_review',
  'queued',
  'failed_retryable',
];
const CAN_OPEN_PAGE: readonly ApplicationStatus[] = [
  'discovered',
  'shortlisted',
  'draft_ready',
  'needs_review',
  'failed_final',
];
export const MANUAL_REPORT_LABEL = 'I have applied';

/** One numbered step of the checklist. The number is decoration; the heading names the step. */
function Step({
  n,
  title,
  done = false,
  aside,
  tone = 'plain',
  children,
}: {
  n: number;
  title: string;
  done?: boolean;
  aside?: ReactNode;
  tone?: 'plain' | 'waiting';
  children: ReactNode;
}): ReactNode {
  const id = useId();
  return (
    <section className={`jaa-rq-step jaa-rq-step--${tone}`} aria-labelledby={id}>
      <div className="jaa-rq-step__head">
        <span className={`jaa-rq-step__num${done ? ' jaa-rq-step__num--done' : ''}`} aria-hidden="true">
          {done ? <Icon name="check" size={16} /> : n}
        </span>
        <h3 className="jaa-rq-step__title" id={id}>
          {title}
        </h3>
        {done ? <span className="jaa-visually-hidden">Done.</span> : null}
        {aside === undefined ? null : <span className="jaa-rq-step__aside">{aside}</span>}
      </div>
      <div className="jaa-rq-step__body">{children}</div>
    </section>
  );
}

/** Why "Open application page" is not offered, in one short sentence; null when it is. */
export function pageBlockedReason(detail: ApplicationDetail): string | null {
  if (detail.job.status === 'expired') return 'This job has closed, so its page is not opened.';
  if (CAN_OPEN_PAGE.includes(detail.status)) return null;
  if (detail.status === 'submitted' || detail.status === 'submitted_manual') {
    return 'You already applied to this job.';
  }
  if (detail.status === 'skipped') return 'You skipped this job. Bring it back to apply.';
  if (detail.status === 'unknown_outcome') {
    return 'It may have arrived already. Tell us what happened first.';
  }
  return 'This is being sent automatically. Opening it too could send it twice.';
}

function ReconcilePanel({ detail, online }: { detail: ApplicationDetail; online: boolean }): ReactNode {
  const groupId = useId();
  const titleId = useId();
  const [choice, setChoice] = useState<ReconcileResolution | null>(null);
  const [problem, setProblem] = useState(false);
  const reconcile = useApiMutation('applicationReconcile');

  const confirm = (): void => {
    if (choice === null) {
      setProblem(true);
      return;
    }
    void reconcile
      .run({ params: { applicationId: detail.id }, body: { resolution: choice } })
      .then((result) => {
        if (!result.ok) return;
        refreshApplicationViews(detail.id);
        announce(`Saved. Status: ${STATUS_PRESENTATION[result.data.status].label}.`);
      });
  };

  return (
    <section className="jaa-card jaa-card--warning jaa-rq-panel" aria-labelledby={titleId}>
      <div className="jaa-card__head">
        <span className="jaa-card__icon">
          <Icon name="alert" size={20} />
        </span>
        <h3 className="jaa-card__title" id={titleId}>
          Did your application arrive?
        </h3>
      </div>
      <p>The employer did not answer clearly. We will not send it again by ourselves.</p>
      <p>Check your email, then tell us what happened.</p>
      <fieldset className="jaa-rq-fieldset" aria-describedby={problem ? `${groupId}-problem` : undefined}>
        <legend className="jaa-label">What happened?</legend>
        {RECONCILE_CHOICES.map((option) => (
          <div key={option.resolution} className="jaa-rq-choice">
            <label className="jaa-rq-radio">
              <input
                type="radio"
                name={groupId}
                value={option.resolution}
                checked={choice === option.resolution}
                disabled={!online || reconcile.isPending}
                aria-describedby={`${groupId}-${option.resolution}`}
                onChange={() => {
                  setChoice(option.resolution);
                  setProblem(false);
                }}
              />
              {option.label}
            </label>
            <p className="jaa-hint" id={`${groupId}-${option.resolution}`}>
              {option.hint}
            </p>
          </div>
        ))}
        {problem ? (
          <p className="jaa-field-error" id={`${groupId}-problem`} role="alert">
            <span aria-hidden="true">! </span>
            Choose one answer first.
          </p>
        ) : null}
      </fieldset>
      {reconcile.error === undefined ? null : (
        <Banner tone="danger" title="Your answer was not saved">
          {errorMessage(reconcile.error)}
        </Banner>
      )}
      <Button variant="primary" block busy={reconcile.isPending} disabled={!online} onClick={confirm}>
        Save my answer
      </Button>
    </section>
  );
}

/** "I have applied": the candidate's own statement, recorded once per application. */
function ReportApplied({ detail, online }: { detail: ApplicationDetail; online: boolean }): ReactNode {
  const [confirming, setConfirming] = useState(false);
  // One key for this application's report: a retry after a lost answer is the same operation.
  const reportKey = useRef<string | null>(null);
  const report = useApiMutation('applicationManualReport');
  const title = detail.job.title;

  const sendReport = (): void => {
    reportKey.current ??= newIdempotencyKey();
    void report
      .run({ params: { applicationId: detail.id }, idempotencyKey: reportKey.current })
      .then((result) => {
        if (!result.ok) return;
        setConfirming(false);
        refreshApplicationViews(detail.id);
        announce(`${title}: marked as applied by you.`);
      });
  };

  return (
    <>
      <Button
        block
        icon="check-circle"
        disabled={!online || report.isPending}
        onClick={() => setConfirming(true)}
      >
        {MANUAL_REPORT_LABEL}
      </Button>
      <p className="jaa-hint">Press this after you sent it on the job page.</p>
      <Dialog
        open={confirming}
        title="Did you send this application?"
        description={`${title} at ${detail.job.company}`}
        onClose={() => {
          if (!report.isPending) setConfirming(false);
        }}
        footer={
          <div className="jaa-row">
            <Button variant="primary" busy={report.isPending} disabled={!online} onClick={sendReport}>
              Yes, I sent it
            </Button>
            <Button data-autofocus disabled={report.isPending} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        }
      >
        <p>We mark it as “Applied by you”. You cannot undo this.</p>
        {report.error === undefined ? null : (
          <Banner tone="danger" title="It was not saved">
            {errorMessage(report.error)}
          </Banner>
        )}
      </Dialog>
    </>
  );
}

/** A friendly card for the states where the checklist is not the point any more. */
function StatusNote({
  detail,
  online,
  onOpenRun,
}: {
  detail: ApplicationDetail;
  online: boolean;
  onOpenRun?: ((runId: string) => void) | undefined;
}): ReactNode {
  const restore = useApiMutation('applicationRestore');
  const { runId } = detail;
  const outcome = (
    <OutcomeButtons
      applicationId={detail.id}
      jobTitle={detail.job.title}
      current={detail.outcome}
      note={detail.outcomeNote}
      allowNote
      online={online}
    />
  );
  switch (detail.status) {
    case 'submitted':
      return (
        <Card tone="success" icon="check-circle" title="Sent (confirmed by employer)" level={3}>
          <p>
            The employer confirmed it
            {detail.submittedAt === null ? '' : ` on ${formatDateTime(detail.submittedAt)}`}.
          </p>
          {detail.receipt === null ? null : (
            <p>
              Receipt number: <strong className="jaa-rq-break">{detail.receipt.providerReceiptId}</strong>
            </p>
          )}
          {outcome}
        </Card>
      );
    case 'submitted_manual':
      return (
        <Card tone="info" icon="user" title="Applied by you" level={3}>
          <p>
            You said you sent it
            {detail.manualReportedAt === null ? '' : ` on ${formatDateTime(detail.manualReportedAt)}`}. The
            employer has not confirmed it to us.
          </p>
          {outcome}
        </Card>
      );
    case 'skipped':
      return (
        <Card
          icon="close"
          title="You skipped this job"
          level={3}
          footer={
            <Button
              busy={restore.isPending}
              disabled={!online}
              onClick={() => {
                void restore.run({ params: { applicationId: detail.id } }).then((result) => {
                  if (!result.ok) return;
                  refreshApplicationViews(detail.id);
                  announce(`${detail.job.title} restored.`);
                });
              }}
            >
              Restore this job
            </Button>
          }
        >
          {restore.error === undefined ? (
            <p>Bring it back if you want to apply after all.</p>
          ) : (
            <Banner tone="danger" title="That did not work">
              {errorMessage(restore.error)}
            </Banner>
          )}
        </Card>
      );
    case 'queued':
    case 'submitting':
    case 'failed_retryable':
      return (
        <Card
          tone="info"
          icon="send"
          title="This is being sent for you"
          level={3}
          footer={
            runId !== null && onOpenRun !== undefined ? (
              <Button onClick={() => onOpenRun(runId)}>See progress</Button>
            ) : undefined
          }
        >
          <p>Automatic sending takes care of it. You do not need to do anything.</p>
        </Card>
      );
    case 'failed_final':
      return (
        <Card tone="danger" icon="alert" title="This could not be sent" level={3}>
          <p>You can get it ready again and apply yourself.</p>
        </Card>
      );
    case 'discovered':
    case 'shortlisted':
    case 'draft_ready':
    case 'needs_review':
    case 'unknown_outcome':
      return null;
  }
}

function SkipJob({ detail, online }: { detail: ApplicationDetail; online: boolean }): ReactNode {
  const skip = useApiMutation('applicationSkip');
  return (
    <div className="jaa-stack jaa-stack--tight">
      <div className="jaa-row">
        <Button
          variant="ghost"
          icon="close"
          busy={skip.isPending}
          disabled={!online}
          onClick={() => {
            void skip.run({ params: { applicationId: detail.id } }).then((result) => {
              if (!result.ok) return;
              refreshApplicationViews(detail.id);
              announce(`${detail.job.title} skipped.`);
            });
          }}
        >
          Skip this job
        </Button>
      </div>
      <p className="jaa-hint">It leaves your to-do list. You can bring it back later.</p>
      {skip.error === undefined ? null : (
        <Banner tone="danger" title="That did not work">
          {errorMessage(skip.error)}
        </Banner>
      )}
    </div>
  );
}

function Loaded({
  detail,
  online,
  stale,
  onOpenRun,
}: {
  detail: ApplicationDetail;
  online: boolean;
  stale: boolean;
  onOpenRun?: ((runId: string) => void) | undefined;
}): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [kitOpen, setKitOpen] = useState(false);
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const status = STATUS_PRESENTATION[detail.status];
  const draft = detail.draft;
  const editable = CAN_EDIT.includes(detail.status);
  const jobNote = JOB_STATUS_NOTE[detail.job.status];
  const answers = new Map((draft?.answers ?? []).map((answer) => [answer.questionId, answer]));
  const confirmations = new Map((draft?.confirmations ?? []).map((item) => [item.questionId, item]));
  const questions = draft?.expectedFields ?? [];
  const waiting = questions.filter((question) => answers.get(question.id)?.status === 'needs_review');
  const settled = questions.filter((question) => answers.get(question.id)?.status !== 'needs_review');
  const blocked = pageBlockedReason(detail);
  const canReport = CAN_REPORT.includes(detail.status);
  const showAnswers = draft !== null && settled.length > 0;
  const showWaiting = draft !== null && waiting.length > 0;
  const numbers = {
    answers: 2,
    waiting: showAnswers ? 3 : 2,
    apply: 2 + (showAnswers ? 1 : 0) + (showWaiting ? 1 : 0),
  };

  const item = (question: (typeof questions)[number]): ReactNode => (
    <QuestionItem
      key={question.id}
      applicationId={detail.id}
      question={question}
      answer={answers.get(question.id)}
      confirmation={confirmations.get(question.id)}
      editable={editable}
      online={online}
      focusOnMount={lastSaved === question.id}
      onSaved={setLastSaved}
    />
  );

  return (
    <div className="jaa-stack">
      <header className="jaa-rq-hero">
        <h2 className="jaa-rq-title" tabIndex={-1} ref={headingRef}>
          {detail.job.title}
        </h2>
        <JobFacts job={detail.job} showRoute />
        <p className="jaa-row">
          <span className="jaa-visually-hidden">Status: </span>
          <Badge tone={status.tone}>{status.label}</Badge>
        </p>
        {detail.statusReason === null ? null : (
          <p className="jaa-rq-reason">{codeText(detail.statusReason)}</p>
        )}
      </header>

      {stale ? (
        <Banner tone="warning" title="This may be out of date">
          We could not refresh it. You see what we loaded before.
        </Banner>
      ) : null}
      {detail.inFlight ? (
        <Banner tone="info" icon="send" title="It may be on its way">
          <span className="jaa-spinner jaa-rq-spinner" aria-hidden="true" />
          We are waiting for the employer. This page updates by itself.
        </Banner>
      ) : null}
      {jobNote === null ? null : (
        <Banner tone={detail.job.status === 'expired' ? 'danger' : 'warning'} title="About this job">
          {jobNote}
        </Banner>
      )}

      <StatusNote detail={detail} online={online} onOpenRun={onOpenRun} />
      {detail.status === 'unknown_outcome' ? <ReconcilePanel detail={detail} online={online} /> : null}

      <div className="jaa-rq-steps">
        <Step n={1} title="Your CV" done={draft?.cv != null}>
          <CvSection
            applicationId={detail.id}
            cv={draft?.cv ?? null}
            hasDraft={draft !== null}
            canPrepare={CAN_PREPARE.includes(detail.status)}
            online={online}
          />
        </Step>

        {!showAnswers ? null : (
          <Step n={numbers.answers} title="Your answers" done aside={`${formatNumber(settled.length)} ready`}>
            {draft.fieldsSource === 'provider_form' ? (
              <p className="jaa-hint">Copy each answer into the form on the job page.</p>
            ) : (
              <p className="jaa-hint">We could not read this form. These are the usual questions.</p>
            )}
            <ul className="jaa-rq-questions" aria-label="Your answers">
              {settled.map(item)}
            </ul>
          </Step>
        )}

        {!showWaiting ? null : (
          <Step
            n={numbers.waiting}
            title="Questions waiting"
            tone="waiting"
            aside={`${formatNumber(waiting.length)} left`}
          >
            <p className="jaa-hint">
              {waiting.length === 1 ? 'One question needs you.' : `${waiting.length} questions need you.`} We
              never guess these.
            </p>
            <ul className="jaa-rq-questions" aria-label="Questions waiting">
              {waiting.map(item)}
            </ul>
          </Step>
        )}

        <Step n={numbers.apply} title="Apply on the job page">
          <Destination detail={detail} blockedReason={blocked} online={online} prominent={draft !== null} />
          {canReport ? <ReportApplied detail={detail} online={online} /> : null}
        </Step>
      </div>

      <MoreOptions hint="Profile details to copy, checklist, skip">
        <Disclosure label="Show my profile details" open={kitOpen} onToggle={setKitOpen}>
          <ProfileKit
            cv={draft?.cv == null ? null : { resumeId: draft.cv.resumeId, filename: draft.cv.filename }}
            online={online}
          />
        </Disclosure>

        {draft === null || draft.consentChecklist.length === 0 ? null : (
          <section className="jaa-stack jaa-stack--tight" aria-label="Before you apply">
            <h4 className="jaa-rq-sub">Before you apply</h4>
            <ul className="jaa-rq-checklist">
              {draft.consentChecklist.map((entry) => (
                <li key={entry.id} className="jaa-rq-checklist__item">
                  <span
                    className={`jaa-rq-checklist__mark${entry.satisfied ? ' jaa-rq-checklist__mark--done' : ''}`}
                    aria-hidden="true"
                  >
                    {entry.satisfied ? <Icon name="check" size={14} /> : null}
                  </span>
                  <span>
                    {entry.label}
                    <span className="jaa-muted">
                      {' '}
                      ({entry.satisfied ? 'done' : 'to do'}
                      {entry.required ? '' : ', optional'})
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {CAN_PREPARE.includes(detail.status) && detail.status !== 'failed_final' ? (
          <section className="jaa-stack jaa-stack--tight" aria-label="Automatic sending">
            <h4 className="jaa-rq-sub">Automatic sending</h4>
            {detail.autoEligibility.eligible ? (
              <p>This job can be sent automatically.</p>
            ) : (
              <>
                <p>Not available for this job. You can apply yourself.</p>
                {detail.autoEligibility.blockers.length === 0 ? null : (
                  <ul className="jaa-rq-plain-list">
                    {detail.autoEligibility.blockers.map((blocker) => (
                      <li key={blocker}>{codeText(blocker)}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>
        ) : null}

        {CAN_SKIP.includes(detail.status) ? <SkipJob detail={detail} online={online} /> : null}
      </MoreOptions>
    </div>
  );
}

export interface ApplicationDetailViewProps {
  applicationId: string;
  onBack: () => void;
  onOpenRun?: (runId: string) => void;
}

export function ApplicationDetailView({
  applicationId,
  onBack,
  onOpenRun,
}: ApplicationDetailViewProps): ReactNode {
  const { online } = useShell();
  const detail = useApiQuery(
    'applicationGet',
    { params: { applicationId } },
    {
      // While something is on its way the outcome arrives from the worker, not from this panel.
      pollMs: (data) =>
        data !== undefined && (data.inFlight || data.status === 'queued' || data.status === 'submitting')
          ? 4000
          : false,
    },
  );

  return (
    <div className="jaa-stack jaa-rq-screen">
      <div className="jaa-row">
        <Button variant="ghost" size="sm" icon="arrow-left" onClick={onBack}>
          Back to my list
        </Button>
      </div>
      {detail.data !== undefined ? (
        <Loaded
          key={detail.data.id}
          detail={detail.data}
          online={online}
          stale={detail.error !== undefined}
          onOpenRun={onOpenRun}
        />
      ) : detail.isLoading ? (
        <Skeleton lines={6} label="Loading the application" />
      ) : (
        <ErrorState
          error={detail.error}
          title="We could not load this application"
          onRetry={detail.refetch}
          retryDisabled={!online}
        />
      )}
    </div>
  );
}

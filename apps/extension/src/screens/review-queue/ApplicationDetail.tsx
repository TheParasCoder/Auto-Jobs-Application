// One application of the queue: the job, where the application goes, the CV, every expected field
// with its answer and evidence, what still needs the candidate, and the manual actions.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ApplicationDetail, ApplicationStatus, ReconcileResolution } from '@jaa/contracts';
import { Badge, Banner, Button, Dialog, ErrorState, errorMessage, Skeleton } from '../../components';
import { newIdempotencyKey } from '../../lib/api-client';
import { formatDateTime } from '../../lib/format';
import { announce } from '../../state/announce';
import { useApiMutation, useApiQuery } from '../../state/api';
import { useShell } from '../../state/shell';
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
const CAN_REPORT: readonly ApplicationStatus[] = ['shortlisted', 'draft_ready', 'needs_review'];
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
const IN_RUN: readonly ApplicationStatus[] = ['queued', 'submitting', 'failed_retryable'];

export const MANUAL_REPORT_LABEL = 'I applied — mark as submitted manually';

function Section({ title, children }: { title: string; children: ReactNode }): ReactNode {
  const id = useId();
  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby={id}>
      <h3 className="jaa-rq-section-title" id={id}>
        {title}
      </h3>
      {children}
    </section>
  );
}

function pageBlockedReason(detail: ApplicationDetail): string | null {
  if (detail.job.status === 'expired')
    return 'The posting has expired, so its application page is not opened.';
  if (CAN_OPEN_PAGE.includes(detail.status)) return null;
  if (detail.status === 'submitted' || detail.status === 'submitted_manual') {
    return 'You have already applied to this job.';
  }
  if (detail.status === 'skipped') return 'This job is skipped. Restore it to apply.';
  if (detail.status === 'unknown_outcome') {
    return 'An application may already have arrived. Settle the outcome below before applying again.';
  }
  return 'This application is part of an Auto Apply run. Opening the page by hand could send it twice.';
}

function ReconcilePanel({ detail, online }: { detail: ApplicationDetail; online: boolean }): ReactNode {
  const groupId = useId();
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
        announce(`Outcome recorded. Status: ${STATUS_PRESENTATION[result.data.status].label}.`);
      });
  };

  return (
    <Section title="We could not confirm whether this application arrived">
      <p>
        The employer’s system did not give a clear answer. Nothing is sent again automatically. Check your
        email or the employer’s site, then choose what happened.
      </p>
      <fieldset className="jaa-rq-fieldset" aria-describedby={problem ? `${groupId}-problem` : undefined}>
        <legend className="jaa-label">What happened to this application?</legend>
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
            Choose one of the three options first.
          </p>
        ) : null}
      </fieldset>
      {reconcile.error === undefined ? null : (
        <Banner tone="danger" title="Your choice was not saved">
          {errorMessage(reconcile.error)}
        </Banner>
      )}
      <div className="jaa-row">
        <Button variant="primary" busy={reconcile.isPending} disabled={!online} onClick={confirm}>
          Confirm my choice
        </Button>
      </div>
    </Section>
  );
}

function ManualActions({ detail, online }: { detail: ApplicationDetail; online: boolean }): ReactNode {
  const [confirming, setConfirming] = useState(false);
  // One key for this application's report: a retry after a lost answer is the same operation.
  const reportKey = useRef<string | null>(null);
  const report = useApiMutation('applicationManualReport');
  const skip = useApiMutation('applicationSkip');
  const restore = useApiMutation('applicationRestore');
  const title = detail.job.title;

  const sendReport = (): void => {
    reportKey.current ??= newIdempotencyKey();
    void report
      .run({ params: { applicationId: detail.id }, idempotencyKey: reportKey.current })
      .then((result) => {
        if (!result.ok) return;
        setConfirming(false);
        refreshApplicationViews(detail.id);
        announce(`${title}: recorded as submitted manually (your report).`);
      });
  };
  const runSkip = (): void => {
    void skip.run({ params: { applicationId: detail.id } }).then((result) => {
      if (!result.ok) return;
      refreshApplicationViews(detail.id);
      announce(`${title} skipped.`);
    });
  };
  const runRestore = (): void => {
    void restore.run({ params: { applicationId: detail.id } }).then((result) => {
      if (!result.ok) return;
      refreshApplicationViews(detail.id);
      announce(`${title} restored.`);
    });
  };

  const canReport = CAN_REPORT.includes(detail.status);
  const canSkip = CAN_SKIP.includes(detail.status);
  const canRestore = detail.status === 'skipped';
  const busy = report.isPending || skip.isPending || restore.isPending;
  const error = report.error ?? skip.error ?? restore.error;

  return (
    <Section title="After you applied">
      {canReport ? (
        <>
          <p className="jaa-muted">
            Use this only after you sent the application yourself. It is recorded as your own report and is
            always shown differently from a submission confirmed by the employer.
          </p>
          <div className="jaa-row">
            <Button disabled={!online || busy} onClick={() => setConfirming(true)}>
              {MANUAL_REPORT_LABEL}
            </Button>
          </div>
        </>
      ) : detail.status === 'submitted_manual' ? (
        <p>
          You reported this application as submitted
          {detail.manualReportedAt === null ? '' : ` on ${formatDateTime(detail.manualReportedAt)}`}. The
          employer has not confirmed it to this service.
        </p>
      ) : detail.status === 'submitted' ? (
        <p>
          The employer’s system confirmed this application
          {detail.submittedAt === null ? '' : ` on ${formatDateTime(detail.submittedAt)}`}.
        </p>
      ) : (
        <p className="jaa-hint">Reporting by hand is not available in the current status.</p>
      )}

      {canSkip || canRestore ? (
        <div className="jaa-row">
          {canSkip ? (
            <Button busy={skip.isPending} disabled={!online || busy} onClick={runSkip}>
              Skip this job
            </Button>
          ) : null}
          {canRestore ? (
            <Button busy={restore.isPending} disabled={!online || busy} onClick={runRestore}>
              Restore this job
            </Button>
          ) : null}
        </div>
      ) : null}

      {error === undefined || confirming ? null : (
        <Banner tone="danger" title="That did not work">
          {errorMessage(error)}
        </Banner>
      )}

      <Dialog
        open={confirming}
        title="Mark as submitted manually?"
        description={`${title} at ${detail.job.company}`}
        onClose={() => {
          if (!report.isPending) setConfirming(false);
        }}
        footer={
          <div className="jaa-row">
            <Button variant="primary" busy={report.isPending} disabled={!online} onClick={sendReport}>
              Yes, I sent it myself
            </Button>
            <Button data-autofocus disabled={report.isPending} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        }
      >
        <p>
          This records your own statement that you applied. It cannot be undone, and this job will not be sent
          by Auto Apply afterwards.
        </p>
        {report.error === undefined ? null : (
          <Banner tone="danger" title="It was not recorded">
            {errorMessage(report.error)}
          </Banner>
        )}
      </Dialog>
    </Section>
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
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const status = STATUS_PRESENTATION[detail.status];
  const draft = detail.draft;
  const editable = CAN_EDIT.includes(detail.status);
  const jobNote = JOB_STATUS_NOTE[detail.job.status];
  const answers = new Map((draft?.answers ?? []).map((answer) => [answer.questionId, answer]));
  const confirmations = new Map((draft?.confirmations ?? []).map((item) => [item.questionId, item]));
  const open = (draft?.answers ?? []).filter((answer) => answer.status === 'needs_review').length;
  const { runId } = detail;

  return (
    <div className="jaa-stack">
      <header className="jaa-stack jaa-stack--tight">
        <h2 className="jaa-rq-title" tabIndex={-1} ref={headingRef}>
          {detail.job.title}
        </h2>
        <JobFacts job={detail.job} />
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
          The latest reload did not work. You are seeing what was loaded before.
        </Banner>
      ) : null}
      {detail.inFlight ? (
        <Banner tone="info" title="Sending may be in progress">
          <span className="jaa-spinner jaa-rq-spinner" aria-hidden="true" />A request to the employer may be
          on its way. It is left to finish; this page updates when the outcome is known.
        </Banner>
      ) : null}
      {jobNote === null ? null : (
        <Banner tone={detail.job.status === 'expired' ? 'danger' : 'warning'} title="About this posting">
          {jobNote}
        </Banner>
      )}
      {runId !== null && IN_RUN.includes(detail.status) && onOpenRun !== undefined ? (
        <div className="jaa-row">
          <Button onClick={() => onOpenRun(runId)}>View the Auto Apply run</Button>
        </div>
      ) : null}

      {detail.status === 'unknown_outcome' ? <ReconcilePanel detail={detail} online={online} /> : null}

      <Section title="Where you apply">
        <Destination detail={detail} blockedReason={pageBlockedReason(detail)} online={online} />
      </Section>

      <Section title="CV for this application">
        <CvSection
          applicationId={detail.id}
          cv={draft?.cv ?? null}
          hasDraft={draft !== null}
          canPrepare={CAN_PREPARE.includes(detail.status)}
          online={online}
        />
      </Section>

      {draft === null ? null : (
        <>
          <Section title="Expected fields and your answers">
            <p className="jaa-muted">
              {draft.fieldsSource === 'provider_form'
                ? 'These are the questions of the employer’s own form.'
                : 'The employer’s form could not be read here, so these are the fields such forms usually ask for. The real page may differ.'}
            </p>
            <p className={open === 0 ? 'jaa-muted' : 'jaa-rq-reason'}>
              {draft.expectedFields.length === 0
                ? 'No fields are expected.'
                : open === 0
                  ? `All ${draft.expectedFields.length} fields are settled.`
                  : `${open} of ${draft.expectedFields.length} fields need your answer.`}
            </p>
            <ul className="jaa-rq-questions" aria-label="Expected fields">
              {draft.expectedFields.map((question) => (
                <QuestionItem
                  key={question.id}
                  applicationId={detail.id}
                  question={question}
                  answer={answers.get(question.id)}
                  confirmation={confirmations.get(question.id)}
                  editable={editable}
                  online={online}
                />
              ))}
            </ul>
          </Section>

          <Section title="Checklist before you apply">
            {draft.consentChecklist.length === 0 ? (
              <p className="jaa-hint">Nothing to check.</p>
            ) : (
              <ul className="jaa-rq-checklist">
                {draft.consentChecklist.map((item) => (
                  <li key={item.id} className="jaa-rq-checklist__item">
                    <span className="jaa-rq-checklist__mark" aria-hidden="true">
                      {item.satisfied ? '✓' : '○'}
                    </span>
                    <span>
                      {item.label}
                      <span className="jaa-muted">
                        {' '}
                        ({item.satisfied ? 'done' : 'to do'}
                        {item.required ? ', required' : ', optional'})
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}

      <Section title="Profile kit">
        <p className="jaa-muted">Your approved details as text you can copy into the employer’s form.</p>
        <Disclosure label="Show profile kit" open={kitOpen} onToggle={setKitOpen}>
          <ProfileKit
            cv={draft?.cv == null ? null : { resumeId: draft.cv.resumeId, filename: draft.cv.filename }}
            online={online}
          />
        </Disclosure>
      </Section>

      {CAN_PREPARE.includes(detail.status) && detail.status !== 'failed_final' ? (
        <Section title="Auto Apply">
          {detail.autoEligibility.eligible ? (
            <p>This application can be included in an Auto Apply run. Start one from the Ready tab.</p>
          ) : (
            <>
              <p>Auto Apply is not available for this application:</p>
              <ul className="jaa-rq-plain-list">
                {detail.autoEligibility.blockers.length === 0 ? (
                  <li>The server did not give a reason.</li>
                ) : (
                  detail.autoEligibility.blockers.map((blocker) => <li key={blocker}>{codeText(blocker)}</li>)
                )}
              </ul>
            </>
          )}
        </Section>
      ) : null}

      {detail.receipt === null ? null : (
        <Section title="Receipt from the employer">
          <dl className="jaa-rq-facts">
            <div>
              <dt>Receipt number</dt>
              <dd className="jaa-rq-break">{detail.receipt.providerReceiptId}</dd>
            </div>
            <div>
              <dt>Accepted</dt>
              <dd>{formatDateTime(detail.receipt.acceptedAt)}</dd>
            </div>
          </dl>
        </Section>
      )}

      <ManualActions detail={detail} online={online} />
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
        <Button variant="ghost" size="sm" onClick={onBack}>
          <span aria-hidden="true">← </span>Back to the queue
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
          title="This application could not be loaded"
          onRetry={detail.refetch}
          retryDisabled={!online}
        />
      )}
    </div>
  );
}

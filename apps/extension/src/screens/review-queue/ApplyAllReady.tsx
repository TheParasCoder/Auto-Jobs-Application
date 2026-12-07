// Guided mode ("Apply to all ready"): walks through the ready applications one at a time, in the
// server's guided order (`guidedQueue`: usable link first, best match first). For each job: open its
// page in a new tab (from the click), copy the answers, then "Done, next job" (the candidate's own
// report that they sent it) or "Skip for now" (nothing changes). The list is taken once when the walk
// starts, so finished jobs leaving the queue do not shift the order.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ApplicationDetail } from '@jaa/contracts';
import {
  Banner,
  BigButton,
  Button,
  Card,
  EmptyState,
  ErrorState,
  errorMessage,
  Icon,
  Skeleton,
} from '../../components';
import { newIdempotencyKey } from '../../lib/api-client';
import { formatNumber } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { removeQueries } from '../../state/query';
import { useShell } from '../../state/shell';
import { CAN_REPORT, pageBlockedReason } from './ApplicationDetail';
import { refreshApplicationViews } from './cache';
import { Destination } from './Destination';
import { DownloadCvButton } from './DownloadCvButton';
import { jobLine } from './JobSummaryBlock';
import { STATUS_PRESENTATION } from './labels';
import { QuestionItem } from './QuestionItem';

export const DONE_NEXT_LABEL = 'Done, next job';
export const SKIP_LABEL = 'Skip for now';

function OneJob({
  detail,
  online,
  last,
  onDone,
  onSkip,
}: {
  detail: ApplicationDetail;
  online: boolean;
  last: boolean;
  onDone: () => void;
  onSkip: () => void;
}): ReactNode {
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [opened, setOpened] = useState(false);
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  // One key per application: pressing "Done" again after a lost answer is the same report.
  const reportKey = useRef<string | null>(null);
  const report = useApiMutation('applicationManualReport');
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const draft = detail.draft;
  const answers = new Map((draft?.answers ?? []).map((answer) => [answer.questionId, answer]));
  const questions = draft?.expectedFields ?? [];
  const waiting = questions.filter((question) => answers.get(question.id)?.status === 'needs_review');
  const settled = questions.filter((question) => answers.get(question.id)?.status === 'resolved');
  const canReport = CAN_REPORT.includes(detail.status);
  const line = jobLine(detail.job);
  const title = detail.job.title;

  const done = (): void => {
    reportKey.current ??= newIdempotencyKey();
    void report
      .run({ params: { applicationId: detail.id }, idempotencyKey: reportKey.current })
      .then((result) => {
        if (!result.ok) return;
        refreshApplicationViews(detail.id);
        announce(`${title}: marked as applied by you.`);
        onDone();
      });
  };

  const item = (question: (typeof questions)[number], editable: boolean): ReactNode => (
    <QuestionItem
      key={question.id}
      applicationId={detail.id}
      question={question}
      answer={answers.get(question.id)}
      confirmation={undefined}
      editable={editable}
      online={online}
      focusOnMount={lastSaved === question.id}
      onSaved={setLastSaved}
    />
  );

  return (
    <article className="jaa-stack" aria-labelledby={titleId}>
      <header className="jaa-rq-hero">
        <h3 className="jaa-rq-title" id={titleId} tabIndex={-1} ref={headingRef}>
          {title}
        </h3>
        <p className="jaa-rq-company">{detail.job.company}</p>
        {line === null ? null : <p className="jaa-rq-meta">{line}</p>}
      </header>

      {!canReport ? (
        <Card tone="info" icon="info" title="This one is not waiting any more" level={3}>
          <p>Its status is now “{STATUS_PRESENTATION[detail.status].label}”. Let us go to the next one.</p>
        </Card>
      ) : (
        <>
          <section className="jaa-rq-step" aria-label="Open the job page">
            <div className="jaa-rq-step__head">
              <span
                className={`jaa-rq-step__num${opened ? ' jaa-rq-step__num--done' : ''}`}
                aria-hidden="true"
              >
                {opened ? <Icon name="check" size={16} /> : 1}
              </span>
              <h4 className="jaa-rq-step__title">Open the job page</h4>
            </div>
            <div className="jaa-rq-step__body">
              <Destination
                detail={detail}
                blockedReason={pageBlockedReason(detail)}
                online={online}
                prominent={!opened}
                onOpened={() => setOpened(true)}
                afterOpenHint="Fill in the form there. Copy your answers from below."
              />
            </div>
          </section>

          <section className="jaa-rq-step" aria-label="Copy your answers">
            <div className="jaa-rq-step__head">
              <span className="jaa-rq-step__num" aria-hidden="true">
                2
              </span>
              <h4 className="jaa-rq-step__title">Copy your answers</h4>
            </div>
            <div className="jaa-rq-step__body">
              {draft?.cv == null ? null : (
                <div className="jaa-rq-file">
                  <span className="jaa-rq-file__icon">
                    <Icon name="file" size={20} />
                  </span>
                  <span className="jaa-rq-file__name">
                    <span className="jaa-muted">Your CV</span>
                    <strong className="jaa-rq-break">{draft.cv.filename}</strong>
                  </span>
                  <DownloadCvButton
                    resumeId={draft.cv.resumeId}
                    filename={draft.cv.filename}
                    disabled={!online}
                  />
                </div>
              )}
              {settled.length === 0 ? (
                <p className="jaa-hint">No answers to copy for this job.</p>
              ) : (
                <ul className="jaa-rq-questions" aria-label="Your answers">
                  {settled.map((question) => item(question, false))}
                </ul>
              )}
            </div>
          </section>

          {waiting.length === 0 ? null : (
            <section className="jaa-rq-step jaa-rq-step--waiting" aria-label="Questions waiting">
              <div className="jaa-rq-step__head">
                <span className="jaa-rq-step__num" aria-hidden="true">
                  !
                </span>
                <h4 className="jaa-rq-step__title">Questions waiting</h4>
              </div>
              <div className="jaa-rq-step__body">
                <p className="jaa-hint">Answer these too, or skip this job for now.</p>
                <ul className="jaa-rq-questions" aria-label="Questions waiting">
                  {waiting.map((question) => item(question, true))}
                </ul>
              </div>
            </section>
          )}

          {report.error === undefined ? null : (
            <Banner tone="danger" title="It was not saved">
              {errorMessage(report.error)}
            </Banner>
          )}
        </>
      )}

      <div className="jaa-rq-walk-actions">
        {canReport ? (
          <>
            {opened ? (
              <BigButton icon="check-circle" busy={report.isPending} disabled={!online} onClick={done}>
                {DONE_NEXT_LABEL}
              </BigButton>
            ) : (
              <Button block icon="check-circle" busy={report.isPending} disabled={!online} onClick={done}>
                {DONE_NEXT_LABEL}
              </Button>
            )}
            <p className="jaa-hint">Press Done only after you sent it. We mark it “Applied by you”.</p>
          </>
        ) : null}
        <Button variant="ghost" block disabled={report.isPending} onClick={onSkip}>
          {canReport ? SKIP_LABEL : last ? 'Finish' : 'Next job'}
        </Button>
      </div>
    </article>
  );
}

function Step({
  applicationId,
  online,
  last,
  onDone,
  onSkip,
}: {
  applicationId: string;
  online: boolean;
  last: boolean;
  onDone: () => void;
  onSkip: () => void;
}): ReactNode {
  const detail = useApiQuery('applicationGet', { params: { applicationId } });
  if (detail.data !== undefined) {
    return <OneJob detail={detail.data} online={online} last={last} onDone={onDone} onSkip={onSkip} />;
  }
  if (detail.isLoading) return <Skeleton lines={6} label="Loading the next job" />;
  return (
    <div className="jaa-stack">
      <ErrorState
        error={detail.error}
        title="We could not load this job"
        onRetry={detail.refetch}
        retryDisabled={!online}
      />
      <Button variant="ghost" block onClick={onSkip}>
        {SKIP_LABEL}
      </Button>
    </div>
  );
}

export interface ApplyAllReadyProps {
  /** The applications to walk through; default: the guided queue of the server. */
  applicationIds?: readonly string[];
  onExit: () => void;
}

/** The guided queue, taken once: the walk keeps its order while jobs leave the queue. */
function GuidedWalk({ onExit }: { onExit: () => void }): ReactNode {
  const { online, navigate } = useShell();
  // The walk takes a list loaded now: one cached earlier (e.g. by the Jobs strip) may miss a job that
  // became ready since.
  useState(() => removeQueries(queryKey('guidedQueue')));
  const queue = useApiQuery('guidedQueue');
  const [ids, setIds] = useState<readonly string[] | null>(null);
  if (ids === null && queue.data !== undefined) {
    setIds(queue.data.items.map((item) => item.application.id));
  }
  if (ids !== null) {
    if (ids.length === 0) {
      return (
        <div className="jaa-stack jaa-rq-screen">
          <div className="jaa-row">
            <Button variant="ghost" size="sm" icon="arrow-left" onClick={onExit}>
              Back to my list
            </Button>
          </div>
          <EmptyState
            icon="check-circle"
            title="Nothing is waiting for you"
            description="No job needs you to press Submit right now. Find new jobs."
            action={
              <Button variant="primary" icon="search" onClick={() => navigate('find-jobs')}>
                Find jobs
              </Button>
            }
          />
        </div>
      );
    }
    return <ApplyAllReady applicationIds={ids} onExit={onExit} />;
  }
  return (
    <div className="jaa-stack jaa-rq-screen">
      <div className="jaa-row">
        <Button variant="ghost" size="sm" icon="arrow-left" onClick={onExit}>
          Back to my list
        </Button>
      </div>
      {queue.status === 'error' ? (
        <ErrorState
          error={queue.error}
          title="We could not load your ready jobs"
          onRetry={queue.refetch}
          retryDisabled={!online}
        />
      ) : (
        <Skeleton lines={6} label="Loading your ready jobs" />
      )}
    </div>
  );
}

export function ApplyAllReady({ applicationIds, onExit }: ApplyAllReadyProps): ReactNode {
  if (applicationIds === undefined) return <GuidedWalk onExit={onExit} />;
  return <Walk applicationIds={applicationIds} onExit={onExit} />;
}

function Walk({
  applicationIds,
  onExit,
}: {
  applicationIds: readonly string[];
  onExit: () => void;
}): ReactNode {
  const { online } = useShell();
  const total = applicationIds.length;
  const [position, setPosition] = useState(0);
  const [applied, setApplied] = useState(0);
  const finishedRef = useRef<HTMLHeadingElement>(null);
  const finished = position >= total;
  const current = applicationIds[position];

  useEffect(() => {
    if (finished) finishedRef.current?.focus();
  }, [finished]);

  const percent = total === 0 ? 100 : Math.round((Math.min(position, total) / total) * 100);

  return (
    <div className="jaa-stack jaa-rq-screen">
      <div className="jaa-row">
        <Button variant="ghost" size="sm" icon="arrow-left" onClick={onExit}>
          Stop and go back
        </Button>
      </div>
      <div className="jaa-screen-title">
        <span className="jaa-screen-title__icon">
          <Icon name="briefcase" size={22} />
        </span>
        <div className="jaa-screen-title__text">
          <h2>Apply one by one</h2>
          <p className="jaa-screen-title__sub" aria-live="polite">
            {finished
              ? `All ${formatNumber(total)} jobs seen`
              : `Job ${formatNumber(position + 1)} of ${formatNumber(total)}`}
          </p>
        </div>
      </div>
      <div
        className="jaa-progress"
        role="progressbar"
        aria-label="Jobs done"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={Math.min(position, total)}
        aria-valuetext={`${formatNumber(Math.min(position, total))} of ${formatNumber(total)} jobs done`}
      >
        <span className="jaa-progress__fill" style={{ width: `${percent}%` }} />
      </div>

      {finished || current === undefined ? (
        <div className="jaa-card jaa-card--success jaa-rq-finish">
          <span className="jaa-rq-finish__art" aria-hidden="true">
            🎉
          </span>
          <h3 className="jaa-rq-title" tabIndex={-1} ref={finishedRef}>
            All done!
          </h3>
          <p>
            {applied === 0
              ? 'You went through every ready job.'
              : `You applied to ${formatNumber(applied)} ${applied === 1 ? 'job' : 'jobs'}. Well done!`}
          </p>
          <BigButton icon="arrow-left" onClick={onExit}>
            Back to my list
          </BigButton>
        </div>
      ) : (
        <Step
          key={current}
          applicationId={current}
          online={online}
          last={position === total - 1}
          onDone={() => {
            setApplied((count) => count + 1);
            setPosition((index) => index + 1);
          }}
          onSkip={() => setPosition((index) => index + 1)}
        />
      )}
    </div>
  );
}

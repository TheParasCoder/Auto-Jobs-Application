import { useId, type ReactNode } from 'react';
import type { ApplicationRef, ApplicationStatus, JobStatus } from '@jaa/contracts';
import { Button, errorMessage } from '../../components';
import { useShell } from '../../state/shell';
import { APPLICATION_STATUS_LABEL } from './labels';
import { useJobActions, type JobActionId } from './use-job-actions';

export interface JobActionBarProps {
  jobId: string;
  jobTitle: string;
  jobStatus: JobStatus;
  application: ApplicationRef | null;
  onApplication: (application: ApplicationRef) => void;
  /** The server's eligibility decision for automatic submission and its reasons. */
  autoEligible: boolean;
  autoBlockers: readonly string[];
}

const CLOSED: readonly ApplicationStatus[] = ['submitted', 'submitted_manual', 'skipped', 'failed_final'];
const IN_RUN: readonly ApplicationStatus[] = ['queued', 'submitting'];

const ACTION_NAME: Readonly<Record<JobActionId, string>> = {
  save: 'Saving',
  manual: 'Manual Apply',
  auto: 'Adding to Auto Apply',
};

/** Save · Manual Apply · Add to Auto Apply, each disabled with a visible reason when it cannot run. */
export function JobActionBar({
  jobId,
  jobTitle,
  jobStatus,
  application,
  onApplication,
  autoEligible,
  autoBlockers,
}: JobActionBarProps): ReactNode {
  const { online, navigate } = useShell();
  const actions = useJobActions({ jobId, jobTitle, application, onApplication });
  const reasonId = useId();
  const autoReasonId = useId();

  const status = application?.status ?? null;
  const closed = status !== null && CLOSED.includes(status);
  const inRun = status !== null && IN_RUN.includes(status);
  const busy = actions.pending !== null;

  let blockedReason: string | null = null;
  if (!online) blockedReason = 'You are offline. Actions are available again when the connection is back.';
  else if (jobStatus === 'expired')
    blockedReason = 'This posting has expired, so it can no longer be applied to.';
  else if (closed && status !== null) {
    blockedReason = `This application is closed (${APPLICATION_STATUS_LABEL[status]}). You can find it in History.`;
  }
  const blocked = blockedReason !== null;

  // Reasons the server gave: from the match, or from the preview after the click.
  let autoReasons: readonly string[] = [];
  if (actions.auto.state === 'blocked') autoReasons = actions.auto.blockers;
  else if (inRun) autoReasons = ['This application is already in an Auto Apply run.'];
  else if (!autoEligible) {
    autoReasons =
      autoBlockers.length > 0 ? autoBlockers : ['The server marked this job as not eligible for Auto Apply.'];
  }
  const autoDisabled = blocked || busy || autoReasons.length > 0 || actions.auto.state === 'added';
  const subject = <span className="jaa-visually-hidden">: {jobTitle}</span>;

  return (
    <div className="jaa-stack jaa-stack--tight">
      {status === null ? null : (
        <p>
          <span className="jaa-muted">Your application: </span>
          <strong>{APPLICATION_STATUS_LABEL[status]}</strong>
        </p>
      )}
      <div className="jaa-row">
        <Button
          size="sm"
          busy={actions.pending === 'save'}
          disabled={blocked || busy || application !== null}
          aria-describedby={blocked ? reasonId : undefined}
          onClick={actions.save}
        >
          {application === null ? 'Save' : 'Saved'}
          {subject}
        </Button>
        <Button
          size="sm"
          busy={actions.pending === 'manual'}
          disabled={blocked || busy}
          aria-describedby={blocked ? reasonId : undefined}
          onClick={actions.manualApply}
        >
          Manual Apply{subject}
        </Button>
        <Button
          size="sm"
          busy={actions.pending === 'auto'}
          disabled={autoDisabled}
          aria-describedby={blocked ? reasonId : autoReasons.length > 0 ? autoReasonId : undefined}
          onClick={actions.addToAuto}
        >
          Add to Auto Apply{subject}
        </Button>
      </div>
      {blockedReason === null ? null : (
        <p className="jaa-hint" id={reasonId}>
          {blockedReason}
        </p>
      )}
      {blocked || autoReasons.length === 0 ? null : (
        <div className="jaa-hint" id={autoReasonId}>
          <p>Auto Apply is not available for this job:</p>
          <ul className="jaa-fj-list">
            {autoReasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
      {actions.auto.state !== 'added' ? null : (
        <div className="jaa-fj-note" role="status">
          <p>
            <span aria-hidden="true">✓ </span>On the Auto Apply list. Nothing is sent until you review and
            start a run in the Review Queue.
          </p>
          <Button size="sm" onClick={() => navigate('review-queue')}>
            Open Review Queue
          </Button>
        </div>
      )}
      {actions.failed === null ? null : (
        <p className="jaa-field-error" role="alert">
          <span aria-hidden="true">! </span>
          {ACTION_NAME[actions.failed]} did not work: {errorMessage(actions.error)}
        </p>
      )}
    </div>
  );
}

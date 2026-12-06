import { useId, type ReactNode } from 'react';
import type { ApplicationRef, ApplicationStatus, JobStatus } from '@jaa/contracts';
import { BigButton, Button, Card, errorMessage, Icon } from '../../components';
import { useShell } from '../../state/shell';
import { FjIcon } from './JobBadges';
import { APPLICATION_STATUS_LABEL } from './labels';
import { useJobActions, type JobActionId } from './use-job-actions';

export interface JobActionBarProps {
  jobId: string;
  jobTitle: string;
  jobStatus: JobStatus;
  application: ApplicationRef | null;
  onApplication: (application: ApplicationRef) => void;
  /** The server's eligibility decision for automatic sending and its reasons. */
  autoEligible: boolean;
  autoBlockers: readonly string[];
  /** card: Apply + a small Save icon. detail: the big Apply button, Save and automatic sending. */
  layout?: 'card' | 'detail';
}

const CLOSED: readonly ApplicationStatus[] = ['submitted', 'submitted_manual', 'skipped', 'failed_final'];
const IN_RUN: readonly ApplicationStatus[] = ['queued', 'submitting'];

const ACTION_NAME: Readonly<Record<JobActionId, string>> = {
  save: 'Saving',
  manual: 'Apply',
  auto: 'Adding to Auto Apply',
};

/**
 * Apply (opens the job in Applied with your answers ready), Save, and Add to Auto Apply when the
 * server allows it. A button that cannot be used says why in words.
 */
export function JobActionBar({
  jobId,
  jobTitle,
  jobStatus,
  application,
  onApplication,
  autoEligible,
  autoBlockers,
  layout = 'card',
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
  if (!online) blockedReason = 'You are offline. Try again when you are back online.';
  else if (jobStatus === 'expired') blockedReason = 'This job is closed. You can no longer apply.';
  else if (closed && status !== null) {
    blockedReason = `You are done with this one (${APPLICATION_STATUS_LABEL[status]}). See it in Applied.`;
  }
  const blocked = blockedReason !== null;
  const describedBy = blocked ? reasonId : undefined;

  // Reasons the server gave: from the match, or from the check after the click.
  let autoReasons: readonly string[] = [];
  if (actions.auto.state === 'blocked') autoReasons = actions.auto.blockers;
  else if (inRun) autoReasons = ['This job is already on the automatic list.'];
  else if (!autoEligible) {
    autoReasons = autoBlockers.length > 0 ? autoBlockers : ['This employer has not allowed it.'];
  }
  const autoAvailable = autoReasons.length === 0 && actions.auto.state !== 'added';
  const subject = <span className="jaa-visually-hidden">: {jobTitle}</span>;
  const saved = application !== null;

  const save =
    layout === 'card' ? (
      <Button
        className={`jaa-fj-save${saved ? ' jaa-fj-save--on' : ''}`}
        busy={actions.pending === 'save'}
        disabled={blocked || busy || saved}
        aria-label={`${saved ? 'Saved' : 'Save'}: ${jobTitle}`}
        aria-describedby={describedBy}
        title={saved ? 'Saved' : 'Save for later'}
        onClick={actions.save}
      >
        {actions.pending === 'save' ? null : <FjIcon name="bookmark" size={20} />}
      </Button>
    ) : (
      <Button
        className={`jaa-fj-save-wide${saved ? ' jaa-fj-save--on' : ''}`}
        busy={actions.pending === 'save'}
        disabled={blocked || busy || saved}
        aria-describedby={describedBy}
        onClick={actions.save}
      >
        {actions.pending === 'save' ? null : <FjIcon name="bookmark" size={18} />}
        {saved ? 'Saved' : 'Save'}
        {subject}
      </Button>
    );

  const applyProps = {
    busy: actions.pending === 'manual',
    disabled: blocked || busy,
    'aria-describedby': describedBy,
    onClick: actions.manualApply,
  };

  const autoButton = !autoAvailable ? null : (
    <Button
      variant="soft"
      size="sm"
      icon="send"
      busy={actions.pending === 'auto'}
      disabled={blocked || busy}
      aria-describedby={describedBy}
      onClick={actions.addToAuto}
    >
      Add to Auto Apply{subject}
    </Button>
  );

  // Not allowed is a normal state here, not an error: say it kindly.
  const autoNote =
    blocked || autoReasons.length === 0 ? null : layout === 'detail' || actions.auto.state === 'blocked' ? (
      <Card tone="info" icon="info" title="Automatic sending is not available" level={3}>
        <div id={autoReasonId} className="jaa-stack jaa-stack--tight">
          <p>You can apply yourself. It only takes a minute.</p>
          <ul className="jaa-fj-list jaa-hint">
            {autoReasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      </Card>
    ) : null;

  return (
    <div className="jaa-stack jaa-stack--tight">
      {layout === 'detail' && status !== null ? (
        <p>
          <span className="jaa-muted">Your application: </span>
          <strong>{APPLICATION_STATUS_LABEL[status]}</strong>
        </p>
      ) : null}
      {layout === 'card' ? (
        <div className="jaa-fj-actions">
          <Button variant="primary" iconEnd="arrow" className="jaa-fj-apply" {...applyProps}>
            Apply{subject}
          </Button>
          {save}
        </div>
      ) : (
        <>
          <BigButton iconEnd="arrow" {...applyProps}>
            Apply{subject}
          </BigButton>
          <p className="jaa-fj-safe">
            <Icon name="shield" size={16} />
            <span>We fill in your answers. You check them before anything is sent.</span>
          </p>
          <div className="jaa-row">
            {save}
            {autoButton}
          </div>
        </>
      )}
      {layout === 'card' && autoButton !== null ? <div className="jaa-row">{autoButton}</div> : null}
      {blockedReason === null ? null : (
        <p className="jaa-hint" id={reasonId}>
          {blockedReason}
        </p>
      )}
      {autoNote}
      {actions.auto.state !== 'added' ? null : (
        <div className="jaa-fj-note jaa-fj-note--success" role="status">
          <p>
            <span aria-hidden="true">✓ </span>On the Auto Apply list. Nothing is sent until you check it in
            Applied.
          </p>
          <Button size="sm" iconEnd="arrow" onClick={() => navigate('review-queue')}>
            Open Applied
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

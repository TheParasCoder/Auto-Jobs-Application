import { useState, type ReactNode } from 'react';
import type { ProfileData, ProfileRevision } from '@jaa/contracts';
import { Badge, Banner, Button, Checkbox, errorMessage, Field } from '../../components';
import { formatDate, formatMonths, formatNumber } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation } from '../../state/api';
import { durationDraft, parseDuration } from '../preferences/answers';
import { countUnconfirmed, formatPeriod } from './profile-data';
import './review-cv.css';

function roleName(data: ProfileData, roleId: string): string {
  const role = data.roles.find((candidate) => candidate.id === roleId);
  if (role === undefined) return 'A role that is no longer listed';
  return role.employer === null ? role.title : `${role.title} at ${role.employer}`;
}

/** The suggestion computed from the CV: what was counted, what was not, and why. */
export function ExperienceSummary({ data }: { data: ProfileData }): ReactNode {
  const { suggestedTotalMonths, snapshotDate, intervals, notCounted } = data.experience;
  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-rc-experience">
      <h3 id="jaa-rc-experience">Total experience (suggestion)</h3>
      {suggestedTotalMonths === null ? (
        <p className="jaa-muted">
          No total could be suggested: none of the roles has a start month. Add start months above, or enter
          your total yourself below.
        </p>
      ) : (
        <p className="jaa-rc-value">
          <strong>{formatMonths(suggestedTotalMonths)}</strong> ({formatNumber(suggestedTotalMonths)} months)
          {snapshotDate === null ? '' : `, counted up to ${formatDate(snapshotDate)}`}
        </p>
      )}
      <p className="jaa-hint">
        Overlapping roles are counted once. This is only a suggestion: the figure you confirm below is the one
        that is used.
      </p>
      <h4 id="jaa-rc-counted">Counted periods</h4>
      {intervals.length === 0 ? (
        <p className="jaa-muted">No periods were counted.</p>
      ) : (
        <ul className="jaa-rc-plain" aria-labelledby="jaa-rc-counted">
          {intervals.map((interval) => (
            <li key={`${interval.roleId}:${interval.start}`}>
              {roleName(data, interval.roleId)}: {formatPeriod(interval.start, interval.end)}
            </li>
          ))}
        </ul>
      )}
      {notCounted.length === 0 ? null : (
        <>
          <h4 id="jaa-rc-not-counted">Not counted</h4>
          <ul className="jaa-rc-plain" aria-labelledby="jaa-rc-not-counted">
            {notCounted.map((entry) => (
              <li key={entry.roleId}>
                {roleName(data, entry.roleId)}: {entry.reason}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export interface ApproveCardProps {
  data: ProfileData;
  draft: ProfileRevision | null;
  approved: ProfileRevision | null;
  /** The saved `experience.total` answer in months; null when there is none. */
  confirmedMonths: number | null;
  /** Offline, or a save is running. */
  disabled: boolean;
  /** Where the next onboarding step is offered after approval. */
  nextStep: ReactNode;
  onApproved: () => void;
}

/** Confirm or override the total, then approve the draft as the profile every later step uses. */
export function ApproveCard({
  data,
  draft,
  approved,
  confirmedMonths,
  disabled,
  nextStep,
  onApproved,
}: ApproveCardProps): ReactNode {
  const suggested = data.experience.suggestedTotalMonths;
  const [duration, setDuration] = useState(() => durationDraft(confirmedMonths ?? suggested));
  // With a confirmed figure already saved, approving keeps it unless the candidate asks to replace it.
  const [saveTotal, setSaveTotal] = useState(confirmedMonths === null);
  const [durationError, setDurationError] = useState<string | undefined>();
  const approve = useApiMutation('profileApprove', {
    invalidate: [queryKey('profileGet'), queryKey('answersList'), queryKey('questionnaireGet')],
    onSuccess: () => {
      announce('Profile approved');
      onApproved();
    },
  });
  const unconfirmed = countUnconfirmed(data);

  const submit = async (): Promise<void> => {
    if (draft === null) return;
    let confirmedTotalMonths: number | null = null;
    if (saveTotal) {
      const parsed = parseDuration(duration);
      if ('error' in parsed) {
        setDurationError(parsed.error);
        announce('The profile was not approved. Check your total experience.');
        return;
      }
      confirmedTotalMonths = parsed.months;
    }
    setDurationError(undefined);
    const result = await approve.run({ body: { expectedVersion: draft.version, confirmedTotalMonths } });
    if (!result.ok) announce('The profile could not be approved');
  };

  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-rc-approve">
      <h3 id="jaa-rc-approve">Confirm and approve</h3>

      <p>
        {confirmedMonths === null ? (
          <Badge tone="warning">Total experience not confirmed yet</Badge>
        ) : (
          <>
            <Badge tone="success">Confirmed total</Badge> {formatMonths(confirmedMonths)} (
            {formatNumber(confirmedMonths)} months)
          </>
        )}
      </p>
      <Checkbox
        label={
          confirmedMonths === null
            ? 'Save the figure below as my confirmed total experience'
            : 'Replace my confirmed total with the figure below'
        }
        checked={saveTotal}
        onCheckedChange={setSaveTotal}
        hint="Saved together with the approval. You can change it later under Preferences."
        disabled={disabled}
      />
      {saveTotal ? (
        <div className="jaa-rc-duration">
          <Field
            label="My total experience: years"
            type="number"
            inputMode="numeric"
            min={0}
            max={80}
            step={1}
            value={duration.years}
            onValueChange={(years) => setDuration({ ...duration, years })}
            suffix="years"
            disabled={disabled}
          />
          <Field
            label="My total experience: months"
            type="number"
            inputMode="numeric"
            min={0}
            max={11}
            step={1}
            value={duration.months}
            onValueChange={(months) => setDuration({ ...duration, months })}
            suffix="months"
            error={durationError}
            hint={
              suggested === null
                ? undefined
                : `Suggested from your CV: ${formatMonths(suggested)}. Change the numbers if that is wrong.`
            }
            disabled={disabled}
          />
        </div>
      ) : null}

      {draft === null ? (
        approved === null ? (
          <p className="jaa-muted">Add your details above first. There is nothing to approve yet.</p>
        ) : (
          <>
            <p>
              <Badge tone="success">Profile approved</Badge>{' '}
              {approved.approvedAt === null ? '' : `on ${formatDate(approved.approvedAt)}`}
            </p>
            <p className="jaa-hint">
              Edit anything above to change it. Changes are kept as a draft until you approve again.
            </p>
            {nextStep}
          </>
        )
      ) : (
        <>
          {approved === null ? null : (
            <p className="jaa-hint">
              You have changes that are not approved yet. Applications keep using the profile approved
              {approved.approvedAt === null ? '' : ` on ${formatDate(approved.approvedAt)}`} until you approve
              again.
            </p>
          )}
          {unconfirmed === 0 ? null : (
            <p role="status">
              <Badge tone="warning">
                {unconfirmed} {unconfirmed === 1 ? 'entry still needs' : 'entries still need'} your
                confirmation
              </Badge>{' '}
              <span className="jaa-hint">
                Only confirmed details are used to answer application questions.
              </span>
            </p>
          )}
          {approve.error === undefined ? null : (
            <Banner tone="danger" title="The profile was not approved">
              {errorMessage(approve.error)}
            </Banner>
          )}
          <div>
            <Button
              variant="primary"
              busy={approve.isPending}
              disabled={disabled}
              onClick={() => void submit()}
            >
              Approve profile
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

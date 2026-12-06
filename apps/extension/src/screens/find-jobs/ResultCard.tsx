import type { ReactNode } from 'react';
import type { ApplicationRef, JobSummary, SearchResult } from '@jaa/contracts';
import { Badge, Button, errorMessage } from '../../components';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation } from '../../state/api';
import { useShell } from '../../state/shell';
import { JobActionBar } from './JobActionBar';
import { FjIcon, JobStatusBadge, MatchBadge, ReasonChips, RouteChip, SourceBadge } from './JobBadges';
import { APPLICATION_STATUS_LABEL, companyInitial, companyTone, WORK_MODE_LABEL } from './labels';

export const resultTitleId = (jobId: string): string => `jaa-fj-result-${jobId}`;

export interface ResultCardProps {
  item: SearchResult;
  onOpen: (jobId: string) => void;
  onApplication: (jobId: string, application: ApplicationRef) => void;
  /** The candidate confirmed that `item` and `into` are the same job. */
  onMerged: (item: SearchResult, into: JobSummary) => void;
  onDuplicateDismissed: (jobId: string) => void;
  /** false when the candidate switched the look-alike questions off in Filters. */
  askAboutDuplicates?: boolean;
}

const COUNTERS = queryKey('countersGet');

function DuplicatePrompt({
  item,
  duplicate,
  onMerged,
  onDuplicateDismissed,
}: {
  item: SearchResult;
  duplicate: JobSummary;
  onMerged: ResultCardProps['onMerged'];
  onDuplicateDismissed: ResultCardProps['onDuplicateDismissed'];
}): ReactNode {
  const { online } = useShell();
  const merge = useApiMutation('jobMerge', { invalidate: [COUNTERS] });
  const dismiss = useApiMutation('jobDismissDuplicate', { invalidate: [COUNTERS] });
  const busy = merge.isPending || dismiss.isPending;
  const error = merge.error ?? dismiss.error;
  const jobId = item.job.id;

  const onMerge = async (): Promise<void> => {
    dismiss.reset();
    const result = await merge.run({ params: { jobId }, body: { intoJobId: duplicate.id } });
    if (!result.ok) return;
    announce(`Merged ${item.job.title} into ${duplicate.title}`);
    onMerged(item, duplicate);
  };
  const onDismiss = async (): Promise<void> => {
    merge.reset();
    const result = await dismiss.run({ params: { jobId }, body: { ofJobId: duplicate.id } });
    if (!result.ok) return;
    announce(`Kept ${item.job.title} as a separate job`);
    onDuplicateDismissed(jobId);
  };

  return (
    <div className="jaa-fj-note jaa-fj-note--warning" role="group" aria-label="Possible duplicate">
      <p>
        Same job as “{duplicate.title}” at {duplicate.company}
        {duplicate.locationText === null ? '' : ` (${duplicate.locationText})`}?
      </p>
      <div className="jaa-row">
        <Button size="sm" busy={merge.isPending} disabled={!online || busy} onClick={() => void onMerge()}>
          Same job: merge
        </Button>
        <Button
          size="sm"
          variant="ghost"
          busy={dismiss.isPending}
          disabled={!online || busy}
          onClick={() => void onDismiss()}
        >
          Not the same
        </Button>
      </div>
      {error === undefined ? null : (
        <p className="jaa-field-error" role="alert">
          <span aria-hidden="true">! </span>
          {errorMessage(error)}
        </p>
      )}
    </div>
  );
}

export function ResultCard({
  item,
  onOpen,
  onApplication,
  onMerged,
  onDuplicateDismissed,
  askAboutDuplicates = true,
}: ResultCardProps): ReactNode {
  const { job, match } = item;
  const titleId = resultTitleId(job.id);
  const place = [job.locationText, job.workMode === null ? null : WORK_MODE_LABEL[job.workMode]]
    .filter((part) => part !== null && part !== '')
    .join(' · ');
  const status = item.application?.status ?? null;

  return (
    <li className={`jaa-fj-job jaa-fj-job--${match.classification}`}>
      <article aria-labelledby={titleId} className="jaa-stack jaa-stack--tight">
        <div className="jaa-fj-job__top">
          <span className={`jaa-fj-avatar jaa-fj-avatar--${companyTone(job.company)}`} aria-hidden="true">
            {companyInitial(job.company)}
          </span>
          <div className="jaa-fj-job__head">
            <h4 className="jaa-fj-job__title">
              <button
                type="button"
                id={titleId}
                className="jaa-fj-title-button"
                aria-describedby={`${titleId}-company`}
                onClick={() => onOpen(job.id)}
              >
                {job.title}
                <span className="jaa-visually-hidden"> (open job details)</span>
              </button>
            </h4>
            <p id={`${titleId}-company`} className="jaa-fj-job__company">
              {job.company}
            </p>
            {place === '' ? null : (
              <p className="jaa-fj-job__place">
                <FjIcon name="pin" size={14} />
                {place}
              </p>
            )}
          </div>
        </div>
        <div className="jaa-row jaa-fj-job__chips">
          <MatchBadge score={match.score} classification={match.classification} />
          <RouteChip route={job.route} />
          <JobStatusBadge status={job.status} />
          <SourceBadge kind={item.sourceLabel} />
          {status === null ? null : <Badge tone="success">{APPLICATION_STATUS_LABEL[status]}</Badge>}
        </div>
        <ReasonChips match={match} />
        {match.dealBreakers.length === 0 ? null : (
          <p className="jaa-fj-stop">
            <span aria-hidden="true">✕ </span>
            Not for you: {match.dealBreakers[0]}
          </p>
        )}
        {item.probableDuplicateOf === null || !askAboutDuplicates ? null : (
          <DuplicatePrompt
            item={item}
            duplicate={item.probableDuplicateOf}
            onMerged={onMerged}
            onDuplicateDismissed={onDuplicateDismissed}
          />
        )}
        <JobActionBar
          jobId={job.id}
          jobTitle={job.title}
          jobStatus={job.status}
          application={item.application}
          onApplication={(application) => onApplication(job.id, application)}
          autoEligible={match.autoEligible}
          autoBlockers={match.autoBlockers}
        />
      </article>
    </li>
  );
}

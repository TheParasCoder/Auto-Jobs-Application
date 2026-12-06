import type { ReactNode } from 'react';
import type { ApplicationRef, JobSummary, SearchResult } from '@jaa/contracts';
import { Badge, Button, errorMessage } from '../../components';
import { formatNumber } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation } from '../../state/api';
import { useShell } from '../../state/shell';
import { JobActionBar } from './JobActionBar';
import { JobStatusBadge, MatchSummary, RouteBadge, SourceBadge } from './JobBadges';
import { formatCompensation, MATCH_CLASS_LABEL, WORK_MODE_LABEL } from './labels';

export const resultTitleId = (jobId: string): string => `jaa-fj-result-${jobId}`;

export interface ResultCardProps {
  item: SearchResult;
  onOpen: (jobId: string) => void;
  onApplication: (jobId: string, application: ApplicationRef) => void;
  /** The candidate confirmed that `item` and `into` are the same job. */
  onMerged: (item: SearchResult, into: JobSummary) => void;
  onDuplicateDismissed: (jobId: string) => void;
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
        <span aria-hidden="true">! </span>
        <strong>Possible duplicate.</strong> This looks like the same job as “{duplicate.title}” at{' '}
        {duplicate.company}
        {duplicate.locationText === null ? '' : ` (${duplicate.locationText})`}. Jobs are never merged without
        you.
      </p>
      <div className="jaa-row">
        <Button size="sm" busy={merge.isPending} disabled={!online || busy} onClick={() => void onMerge()}>
          Same job: merge
        </Button>
        <Button
          size="sm"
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
}: ResultCardProps): ReactNode {
  const { job, match } = item;
  const titleId = resultTitleId(job.id);
  const classification = MATCH_CLASS_LABEL[match.classification];
  const pay = formatCompensation(job.compensation);
  const place = [job.locationText, job.workMode === null ? null : WORK_MODE_LABEL[job.workMode]]
    .filter((part) => part !== null && part !== '')
    .join(' · ');

  return (
    <li className="jaa-card jaa-fj-result">
      <article aria-labelledby={titleId} className="jaa-stack jaa-stack--tight">
        <div>
          <h4 className="jaa-fj-result__title">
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
          <p id={`${titleId}-company`}>
            {job.company}
            {place === '' ? null : <span className="jaa-muted"> · {place}</span>}
          </p>
          {pay === null ? null : <p className="jaa-muted">Pay stated: {pay}</p>}
        </div>
        <div className="jaa-row">
          <Badge tone={classification.tone}>{classification.label}</Badge>
          <SourceBadge kind={item.sourceLabel} />
          <JobStatusBadge status={job.status} />
          {item.aliasCount > 1 ? (
            <Badge title="The same job was found in several postings and is counted once.">
              {formatNumber(item.aliasCount)} postings, counted once
            </Badge>
          ) : null}
        </div>
        <RouteBadge route={job.route} />
        <MatchSummary match={match} />
        {item.probableDuplicateOf === null ? null : (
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

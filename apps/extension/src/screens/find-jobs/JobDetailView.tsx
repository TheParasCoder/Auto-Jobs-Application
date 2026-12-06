import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ApplicationRef, JobDetail, MatchResult, RouteLabel } from '@jaa/contracts';
import {
  Badge,
  Banner,
  Button,
  ErrorState,
  errorMessage,
  ExternalLink,
  Select,
  Skeleton,
} from '../../components';
import { isNetworkFailure } from '../../lib/api-client';
import { formatDate, formatDateTime } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { setQueryData } from '../../state/query';
import { useShell } from '../../state/shell';
import { JobActionBar } from './JobActionBar';
import { JobStatusBadge, MatchSummary, RouteBadge, SourceBadge } from './JobBadges';
import { checked, isJobDetail } from './shape';
import { EMPLOYMENT_TYPE_LABEL, formatCompensation, MATCH_CLASS_LABEL, WORK_MODE_LABEL } from './labels';

export interface JobDetailViewProps {
  jobId: string;
  /** The match of this job in the current search, when it was opened from the results. */
  match: MatchResult | null;
  /** Display names by provider id (from the policy route). */
  providerNames: ReadonlyMap<string, string>;
  onBack: () => void;
  onApplication: (jobId: string, application: ApplicationRef) => void;
  /** The job changed on the server (route label): lists showing it should follow. */
  onJobChanged: (job: JobDetail) => void;
}

const LABEL_OPTIONS = [
  { value: 'unsure', label: 'Not sure' },
  { value: 'native', label: 'Easy Apply (I apply on the site that lists it)' },
  { value: 'external', label: 'Company site (it sends me to another site)' },
] as const;

function Fact({ term, children }: { term: string; children: ReactNode }): ReactNode {
  return (
    <div>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function RouteLabelControl({
  job,
  onJobChanged,
}: {
  job: JobDetail;
  onJobChanged: (job: JobDetail) => void;
}): ReactNode {
  const { online } = useShell();
  const setLabel = useApiMutation('jobSetRouteLabel');
  const onChange = async (value: string): Promise<void> => {
    const label: RouteLabel | null = value === 'native' || value === 'external' ? value : null;
    const result = await setLabel.run({ params: { jobId: job.id }, body: { label } });
    if (!result.ok) return;
    setQueryData(queryKey('jobGet', { params: { jobId: job.id } }), result.data);
    onJobChanged(result.data);
    announce(label === null ? 'Your label was removed' : 'Your label was saved');
  };
  return (
    <Select
      label="Your label: how do you apply?"
      hint="Changes only the Easy / on-site filter. A label never allows automatic submission."
      value={job.routeLabel ?? 'unsure'}
      onValueChange={(value) => void onChange(value)}
      options={LABEL_OPTIONS}
      disabled={!online || setLabel.isPending}
      {...(setLabel.error === undefined ? {} : { error: errorMessage(setLabel.error) })}
    />
  );
}

export function JobDetailView({
  jobId,
  match,
  providerNames,
  onBack,
  onApplication,
  onJobChanged,
}: JobDetailViewProps): ReactNode {
  const { online } = useShell();
  const query = checked(useApiQuery('jobGet', { params: { jobId } }), isJobDetail);
  // An application created from this view, until the job is loaded again.
  const [created, setCreated] = useState<ApplicationRef | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const job = query.data;
  const loaded = job !== undefined;

  // Keyboard and screen-reader users land on the job, not at the top of the panel.
  useEffect(() => {
    if (loaded) headingRef.current?.focus();
  }, [loaded]);

  const back = (
    <div>
      <Button size="sm" onClick={onBack}>
        <span aria-hidden="true">← </span>Back to results
      </Button>
    </div>
  );

  if (job === undefined) {
    return (
      <section className="jaa-stack" aria-label="Job details">
        {back}
        {query.status === 'error' ? (
          <ErrorState
            title="This job could not be loaded"
            error={query.error}
            onRetry={query.refetch}
            retryDisabled={!online && isNetworkFailure(query.error)}
          />
        ) : (
          <Skeleton lines={5} label="Loading the job" />
        )}
      </section>
    );
  }

  const application = created ?? job.application;
  const pay = formatCompensation(job.compensation);
  const classification = match === null ? null : MATCH_CLASS_LABEL[match.classification];
  const labelled = job.routeLabel !== null;

  return (
    <section className="jaa-stack" aria-label="Job details">
      {back}
      {query.error === undefined ? null : (
        <Banner tone="warning" title="Showing the last loaded version">
          {errorMessage(query.error)}
        </Banner>
      )}
      <div className="jaa-stack jaa-stack--tight">
        <h3 ref={headingRef} tabIndex={-1} className="jaa-fj-detail-title">
          {job.title}
        </h3>
        <p>{job.company}</p>
        <div className="jaa-row">
          {classification === null ? null : <Badge tone={classification.tone}>{classification.label}</Badge>}
          <SourceBadge kind={job.sourceKind} />
          <JobStatusBadge status={job.status} />
        </div>
      </div>

      {job.mergedIntoJobId === null ? null : (
        <Banner tone="info" title="You merged this job into another one">
          It is shown and counted as part of that job.
        </Banner>
      )}
      {job.status === 'expired' ? (
        <Banner tone="danger" title="This posting has expired">
          It was no longer listed by its source
          {job.expiredAt === null ? '' : ` (${formatDate(job.expiredAt)})`}. Applying is disabled.
        </Banner>
      ) : job.status === 'stale' ? (
        <Banner tone="warning" title="This posting may be out of date">
          Its source has not confirmed it recently (last seen {formatDateTime(job.lastSeenAt)}). It cannot
          enter Auto Apply until the source is updated.
        </Banner>
      ) : null}

      <dl className="jaa-fj-facts">
        <Fact term="Location">{job.locationText ?? 'Not stated'}</Fact>
        <Fact term="Work mode">{job.workMode === null ? 'Not stated' : WORK_MODE_LABEL[job.workMode]}</Fact>
        <Fact term="Employment type">
          {job.employmentType === null ? 'Not stated' : EMPLOYMENT_TYPE_LABEL[job.employmentType]}
        </Fact>
        <Fact term="Pay stated">{pay ?? 'Not stated'}</Fact>
        {job.requisitionId === null ? null : <Fact term="Reference">{job.requisitionId}</Fact>}
        <Fact term="Published">{job.publishedAt === null ? 'Not stated' : formatDate(job.publishedAt)}</Fact>
        <Fact term="Last seen">{formatDateTime(job.lastSeenAt)}</Fact>
      </dl>

      <section className="jaa-stack jaa-stack--tight" aria-label="How to apply">
        <h4>How to apply</h4>
        <RouteBadge route={job.route} />
        {labelled ? (
          <p className="jaa-hint">
            Without your label: <RouteBadge route={job.sourceRoute} />
          </p>
        ) : null}
        <RouteLabelControl job={job} onJobChanged={onJobChanged} />
        <ul className="jaa-fj-list jaa-fj-list--plain">
          <li>
            <ExternalLink href={job.originalUrl}>Open the posting</ExternalLink>
          </li>
          {/* An expired posting can still be read, but applying is disabled: no way to its form. */}
          {job.status === 'expired' || job.applyUrl === null || job.applyUrl === job.originalUrl ? null : (
            <li>
              <ExternalLink href={job.applyUrl}>Open the application page</ExternalLink>
            </li>
          )}
        </ul>
        {job.status === 'expired' && job.applyUrl !== null ? (
          <p className="jaa-hint">This posting has expired, so its application page is not offered.</p>
        ) : null}
      </section>

      {match === null ? null : (
        <section className="jaa-stack jaa-stack--tight" aria-label="Match">
          <h4>Match with your profile</h4>
          <MatchSummary match={match} heading="h5" />
        </section>
      )}

      <section className="jaa-stack jaa-stack--tight" aria-label="Actions">
        <h4>Actions</h4>
        <JobActionBar
          jobId={job.id}
          jobTitle={job.title}
          jobStatus={job.status}
          application={application}
          onApplication={(ref) => {
            setCreated(ref);
            onApplication(job.id, ref);
          }}
          autoEligible={job.autoEligibility.eligible}
          autoBlockers={job.autoEligibility.blockers}
        />
      </section>

      <section className="jaa-stack jaa-stack--tight" aria-label="Description">
        <h4>Description</h4>
        {job.descriptionText.trim() === '' ? (
          <p className="jaa-hint">No description was provided.</p>
        ) : (
          <p className="jaa-fj-description">{job.descriptionText}</p>
        )}
      </section>

      {job.sources.length === 0 ? null : (
        <section className="jaa-stack jaa-stack--tight" aria-label="Where it was found">
          <h4>Where it was found</h4>
          <ul className="jaa-fj-list jaa-fj-list--plain">
            {job.sources.map((source) => (
              <li key={`${source.provider}|${source.tenant}|${source.sourceJobId}`}>
                <ExternalLink href={source.url}>
                  {providerNames.get(source.provider) ??
                    (source.provider === 'manual' ? 'Your entry' : source.provider)}
                </ExternalLink>
                <span className="jaa-hint"> · last seen {formatDateTime(source.lastSeenAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

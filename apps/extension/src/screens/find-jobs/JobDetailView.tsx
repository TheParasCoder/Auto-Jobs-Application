import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ApplicationRef, JobDetail, MatchResult, RouteLabel } from '@jaa/contracts';
import {
  Badge,
  Banner,
  Button,
  Disclosure,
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
import { JobStatusBadge, MatchBadge, MatchSummary, RouteBadge, RouteChip, SourceBadge } from './JobBadges';
import { checked, isJobDetail } from './shape';
import {
  companyInitial,
  companyTone,
  EMPLOYMENT_TYPE_LABEL,
  formatCompensation,
  WORK_MODE_LABEL,
} from './labels';

export interface JobDetailViewProps {
  jobId: string;
  /** The match of this job in the current search, when it was opened from the results. */
  match: MatchResult | null;
  /** How many listings of this job were counted as one (from the results). */
  aliasCount?: number;
  /** Display names by provider id (from the policy route). */
  providerNames: ReadonlyMap<string, string>;
  onBack: () => void;
  onApplication: (jobId: string, application: ApplicationRef) => void;
  /** The job changed on the server (route label): lists showing it should follow. */
  onJobChanged: (job: JobDetail) => void;
}

const LABEL_OPTIONS = [
  { value: 'unsure', label: 'Not sure' },
  { value: 'native', label: 'Easy apply (I apply on the site that shows it)' },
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
    announce(label === null ? 'Your note was removed' : 'Your note was saved');
  };
  return (
    <Select
      label="Your note: how do you apply?"
      hint="Only used by the Easy apply filter. We never send anything because of it."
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
  aliasCount = 1,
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
      <Button size="sm" variant="ghost" icon="arrow-left" onClick={onBack}>
        Back to results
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
  const labelled = job.routeLabel !== null;

  return (
    <section className="jaa-stack" aria-label="Job details">
      {back}
      {query.error === undefined ? null : (
        <Banner tone="warning" title="Showing the last loaded version">
          {errorMessage(query.error)}
        </Banner>
      )}
      <div className="jaa-fj-detail-head">
        <div className="jaa-fj-job__top">
          <span className={`jaa-fj-avatar jaa-fj-avatar--${companyTone(job.company)}`} aria-hidden="true">
            {companyInitial(job.company)}
          </span>
          <div className="jaa-fj-job__head">
            <h3 ref={headingRef} tabIndex={-1} className="jaa-fj-detail-title">
              {job.title}
            </h3>
            <p className="jaa-fj-job__company">{job.company}</p>
          </div>
        </div>
        <div className="jaa-row">
          {match === null ? null : <MatchBadge score={match.score} classification={match.classification} />}
          <RouteChip route={job.route} />
          <JobStatusBadge status={job.status} />
          <SourceBadge kind={job.sourceKind} />
          {aliasCount > 1 ? (
            <Badge title="The same job was listed more than once. We show it once.">
              Listed {aliasCount} times
            </Badge>
          ) : null}
        </div>
      </div>

      {job.mergedIntoJobId === null ? null : (
        <Banner tone="info" title="You merged this job into another one">
          It is shown as part of that job.
        </Banner>
      )}
      {job.status === 'expired' ? (
        <Banner tone="warning" title="This job is closed">
          It was taken down
          {job.expiredAt === null ? '' : ` on ${formatDate(job.expiredAt)}`}. You can no longer apply.
        </Banner>
      ) : job.status === 'stale' ? (
        <Banner tone="warning" title="This job may be old">
          Last seen {formatDateTime(job.lastSeenAt)}. It may already be filled.
        </Banner>
      ) : null}

      <section className="jaa-stack jaa-stack--tight" aria-label="Actions">
        <h4 className="jaa-visually-hidden">Actions</h4>
        <JobActionBar
          layout="detail"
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

      <section className="jaa-fj-panel" aria-label="About the job">
        <h4>About the job</h4>
        <dl className="jaa-fj-facts">
          <Fact term="Place">{job.locationText ?? 'Not stated'}</Fact>
          <Fact term="Work">{job.workMode === null ? 'Not stated' : WORK_MODE_LABEL[job.workMode]}</Fact>
          <Fact term="Job type">
            {job.employmentType === null ? 'Not stated' : EMPLOYMENT_TYPE_LABEL[job.employmentType]}
          </Fact>
          <Fact term="Pay">{pay ?? 'Not stated'}</Fact>
          {job.requisitionId === null ? null : <Fact term="Job number">{job.requisitionId}</Fact>}
          <Fact term="Posted">{job.publishedAt === null ? 'Not stated' : formatDate(job.publishedAt)}</Fact>
          <Fact term="Last seen">{formatDateTime(job.lastSeenAt)}</Fact>
        </dl>
      </section>

      {match === null ? null : (
        <section className="jaa-fj-panel" aria-label="Match">
          <h4>How well it fits you</h4>
          <MatchSummary match={match} heading="h5" />
        </section>
      )}

      <section className="jaa-fj-panel" aria-label="How to apply">
        <h4>How to apply</h4>
        <RouteBadge route={job.route} />
        <ul className="jaa-fj-list jaa-fj-list--plain">
          <li>
            <ExternalLink href={job.originalUrl}>Open the posting</ExternalLink>
          </li>
          {/* A closed posting can still be read, but applying is off: no way to its form. */}
          {job.status === 'expired' || job.applyUrl === null || job.applyUrl === job.originalUrl ? null : (
            <li>
              <ExternalLink href={job.applyUrl}>Open the application page</ExternalLink>
            </li>
          )}
        </ul>
        {job.status === 'expired' && job.applyUrl !== null ? (
          <p className="jaa-hint">This job is closed, so its application page is not offered.</p>
        ) : null}
        <Disclosure summary="Is this wrong?" hint="Tell us how you apply for this job.">
          {labelled ? (
            <p className="jaa-hint">
              Without your note: <RouteBadge route={job.sourceRoute} />
            </p>
          ) : null}
          <RouteLabelControl job={job} onJobChanged={onJobChanged} />
        </Disclosure>
      </section>

      <section className="jaa-fj-panel" aria-label="Description">
        <h4>Description</h4>
        {job.descriptionText.trim() === '' ? (
          <p className="jaa-hint">No description was given.</p>
        ) : (
          <p className="jaa-fj-description">{job.descriptionText}</p>
        )}
      </section>

      {job.sources.length === 0 ? null : (
        <section className="jaa-fj-panel" aria-label="Where it was found">
          <h4>Where we found it</h4>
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

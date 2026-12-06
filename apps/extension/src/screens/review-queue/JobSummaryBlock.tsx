import type { ReactNode } from 'react';
import type { JobSummary } from '@jaa/contracts';
import { Badge } from '../../components';
import {
  compensationText,
  EMPLOYMENT_TYPE_LABEL,
  jobPlace,
  ROUTE_EVIDENCE_LABEL,
  ROUTE_LABEL,
  ROUTE_TONE,
} from './labels';

/** How the application is made, with where that knowledge comes from. Text, not colour, carries it. */
export function RouteBadge({ route }: { route: JobSummary['route'] }): ReactNode {
  return (
    <>
      <Badge tone={ROUTE_TONE[route.type]}>{ROUTE_LABEL[route.type]}</Badge>
      <span className="jaa-muted" title={route.evidence.detail === '' ? undefined : route.evidence.detail}>
        Evidence: {ROUTE_EVIDENCE_LABEL[route.evidence.source]}
      </span>
    </>
  );
}

/** Company, place, contract type and pay of a job. All of it is untrusted text, rendered as text. */
export function JobFacts({ job }: { job: JobSummary }): ReactNode {
  const place = jobPlace(job);
  const pay = compensationText(job.compensation);
  return (
    <div className="jaa-stack jaa-stack--tight">
      <p className="jaa-rq-company">{job.company}</p>
      {place === null ? null : <p className="jaa-muted">{place}</p>}
      {job.employmentType === null && pay === null ? null : (
        <p className="jaa-muted">
          {[job.employmentType === null ? null : EMPLOYMENT_TYPE_LABEL[job.employmentType], pay]
            .filter((part) => part !== null)
            .join(' · ')}
        </p>
      )}
      <div className="jaa-row">
        <RouteBadge route={job.route} />
        {job.sourceKind === 'manual' ? <Badge>Manual entry</Badge> : null}
        {job.status === 'active' ? null : (
          <Badge tone={job.status === 'expired' ? 'danger' : 'warning'}>
            {job.status === 'expired' ? 'Posting expired' : 'Posting may be closed'}
          </Badge>
        )}
      </div>
    </div>
  );
}

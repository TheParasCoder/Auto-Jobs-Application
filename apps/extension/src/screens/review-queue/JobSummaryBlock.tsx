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

/** How the application is made. The tooltip says how we know; text, not colour, carries it. */
export function RouteBadge({ route }: { route: JobSummary['route'] }): ReactNode {
  return (
    <Badge
      tone={ROUTE_TONE[route.type]}
      title={`How we know: ${ROUTE_EVIDENCE_LABEL[route.evidence.source]}`}
    >
      {ROUTE_LABEL[route.type]}
    </Badge>
  );
}

/** "Dubai, UAE · Hybrid · Full time · AED 18,000 – AED 22,000 per month", or null. */
export function jobLine(job: JobSummary): string | null {
  const parts = [
    jobPlace(job),
    job.employmentType === null ? null : EMPLOYMENT_TYPE_LABEL[job.employmentType],
    compensationText(job.compensation),
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(' · ');
}

/** Company, place, contract type and pay of a job. All of it is untrusted text, rendered as text. */
export function JobFacts({ job, showRoute = false }: { job: JobSummary; showRoute?: boolean }): ReactNode {
  const line = jobLine(job);
  const closed = job.status !== 'active';
  return (
    <div className="jaa-rq-facts-block">
      <p className="jaa-rq-company">{job.company}</p>
      {line === null ? null : <p className="jaa-rq-meta">{line}</p>}
      {showRoute || closed || job.sourceKind === 'manual' ? (
        <p className="jaa-row">
          {showRoute ? <RouteBadge route={job.route} /> : null}
          {job.sourceKind === 'manual' ? <Badge>Added by you</Badge> : null}
          {closed ? (
            <Badge tone={job.status === 'expired' ? 'danger' : 'warning'}>
              {job.status === 'expired' ? 'Job closed' : 'May be closed'}
            </Badge>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

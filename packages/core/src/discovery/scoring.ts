import type { MatchResult, Preferences, SearchParams } from '@jaa/contracts';
import { effectiveRoute, probableDuplicate, questionnaireStatus, scoreJob } from '@jaa/domain';
import type { DuplicateCandidate, MatchCandidate } from '@jaa/domain';

import type { CandidateInputs } from './candidate';
import { effectiveJobStatus, sourceRouteOf } from './job-records';
import type { CanonicalJobRow, JobAliasRef, JobLink } from './job-records';

/** Scores jobs for one search run: the run's snapshot of the rules plus the candidate's approved data. */
export interface RunScorer {
  score(job: CanonicalJobRow, link: JobLink | null, probableDuplicatePending: boolean): MatchResult;
}

export function createRunScorer(params: SearchParams, inputs: CandidateInputs, now: Date): RunScorer {
  // The snapshot taken at start, with this run's own titles, locations and filter on top.
  const preferences: Preferences = {
    ...params.preferences,
    locations: params.locations,
    routeFilter: params.routeFilter,
  };
  const candidate: MatchCandidate = {
    profile: inputs.profile,
    answers: inputs.answers,
    titles: params.titles,
    questionnaire: questionnaireStatus(inputs.profile, params.preferences, inputs.answers, now),
    routeFilter: params.routeFilter,
  };
  return {
    score: (job, link, probableDuplicatePending) =>
      scoreJob(
        {
          id: job.id,
          title: job.title,
          company: job.company,
          // City and country are left out on purpose: the rules then read every place the text names.
          locationText: job.locationText,
          workMode: job.workMode,
          descriptionText: job.descriptionText,
          compensation: job.compensation,
          status: effectiveJobStatus(job, now),
          route: effectiveRoute(sourceRouteOf(job), link?.routeLabel ?? null),
          probableDuplicatePending,
        },
        candidate,
        preferences,
        now,
      ),
  };
}

/** A canonical job (with everything the user merged into it) as the duplicate check sees it. */
export interface DuplicateSubject {
  job: CanonicalJobRow;
  aliases: readonly JobAliasRef[];
}

// Every manual entry is its own "board": two of them are never two postings of one source.
function boardKey(jobId: string, alias: JobAliasRef): string {
  return alias.provider === 'manual' ? `manual|${jobId}` : `${alias.provider}|${alias.tenant}`;
}

function identityOf(subject: DuplicateSubject): DuplicateCandidate {
  const { job } = subject;
  const alias = subject.aliases[0];
  return {
    provider: alias?.provider ?? 'manual',
    tenant: alias === undefined || alias.provider === 'manual' ? job.id : alias.tenant,
    sourceJobId: alias?.sourceJobId ?? job.id,
    company: job.company,
    requisitionId: job.requisitionId,
    originalUrl: job.originalUrl,
    applyUrl: job.applyUrl,
    title: job.title,
    locationText: job.locationText,
  };
}

/**
 * Probably the same vacancy, to be shown for a manual merge (10-domain section 6). Two postings that
 * one board lists side by side are different vacancies, whichever aliases the jobs have collected.
 */
export function probablySameJob(a: DuplicateSubject, b: DuplicateSubject): boolean {
  if (a.job.id === b.job.id) return false;
  const boards = new Set(a.aliases.map((alias) => boardKey(a.job.id, alias)));
  if (b.aliases.some((alias) => boards.has(boardKey(b.job.id, alias)))) return false;
  return probableDuplicate(identityOf(a), identityOf(b));
}

import { MAX_BLOCKERS } from '@jaa/contracts';
import type { Application, ApplicationDetail } from '@jaa/contracts';
import type { Db } from '@jaa/db';
import { describeAutoBlocker, isInFlight } from '@jaa/domain';

import type { AppContext } from '../context';
import { loadJobLinks, loadVisibleJobs } from '../discovery/job-records';
import { loadPolicyFacts } from '../policy';
import { applicationNotFound, toApplication, toDraft, toReceipt } from './records';
import type { ApplicationRow } from './records';
import { evaluateApplicationEligibility, hasUnsettledAttempt, loadApplicationParts } from './run-support';

/** `Application` for a row of this user: the row plus its job as cards show it (the user's label included). */
export async function buildApplication(
  ctx: Pick<AppContext, 'clock'>,
  db: Db,
  application: ApplicationRow,
): Promise<Application> {
  const jobId = application.canonicalJobId;
  const job = (await loadVisibleJobs(db, application.userId, [jobId])).get(jobId);
  if (job === undefined) throw applicationNotFound();
  const label = (await loadJobLinks(db, application.userId, [jobId])).get(jobId)?.routeLabel ?? null;
  return toApplication(application, job, label, ctx.clock.now());
}

/**
 * `ApplicationDetail`: the application, its job, the current draft, auto-submit eligibility by the
 * effective policy (sentences, like the job-level blockers) and the stored receipt, if any.
 */
export async function buildApplicationDetail(
  ctx: AppContext,
  db: Db,
  application: ApplicationRow,
): Promise<ApplicationDetail> {
  const now = ctx.clock.now();
  const loaded = await loadApplicationParts(ctx, db, application);
  if (loaded === null) throw applicationNotFound();
  const { job, draft, cv, receipt } = loaded;
  const label = (await loadJobLinks(db, application.userId, [job.id])).get(job.id)?.routeLabel ?? null;
  const facts = await loadPolicyFacts(db, ctx);
  const eligibility = evaluateApplicationEligibility(ctx, facts, loaded, now);
  return {
    ...toApplication(application, job, label, now),
    draft: draft === null ? null : toDraft(draft, cv),
    autoEligibility: {
      eligible: eligibility.eligible,
      blockers: eligibility.blockers.slice(0, MAX_BLOCKERS).map((blocker) => describeAutoBlocker(blocker)),
    },
    inFlight:
      isInFlight(application.status) || (await hasUnsettledAttempt(db, application.userId, application.id)),
    receipt: receipt === null ? null : toReceipt(receipt),
  };
}

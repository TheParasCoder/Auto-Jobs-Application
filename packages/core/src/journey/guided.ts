// Guided one-by-one mode: the ready applications the candidate submits on the employer's or a
// portal's site, in a sensible order, each with where the click will lead.
import { MAX_GUIDED_ITEMS, MAX_PREVIEW_APPLICATIONS } from '@jaa/contracts';
import type { GuidedItem, GuidedQueue } from '@jaa/contracts';
import { applications, searchResults } from '@jaa/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { toApplication } from '../applications/records';
import { assessHandoff } from '../applications/service';
import { loadAutoApplySetting, usableStandingConsent } from '../auto-apply/state';
import type { AppContext } from '../context';
import { loadApprovedProfileData } from '../discovery/candidate';
import { loadJobLinks, loadVisibleJobs } from '../discovery/job-records';
import { loadLatestSearchRun } from '../discovery/search';
import { loadPolicyFacts } from '../policy';
import { assess } from '../runs/service';

interface Ranked {
  item: GuidedItem;
  updatedAt: number;
}

/**
 * `guidedQueue`: every `draft_ready` application (outside a run) is waiting for the candidate. The
 * order: those with a usable link first; those Auto apply could still send on its own last; then the
 * best match of the latest search; then the oldest ready first. The handoff is judged exactly like
 * `applicationHandoff` but nothing is written: that route records the click.
 */
export async function getGuidedQueue(ctx: AppContext, userId: string): Promise<GuidedQueue> {
  const now = ctx.clock.now();
  const ready = and(eq(applications.userId, userId), eq(applications.status, 'draft_ready'));
  const [{ total } = { total: 0 }] = await ctx.db
    .select({ total: sql<number>`count(*)::int` })
    .from(applications)
    .where(ready);
  const rows = await ctx.db
    .select()
    .from(applications)
    .where(ready)
    .orderBy(asc(applications.updatedAt), asc(applications.id))
    .limit(MAX_PREVIEW_APPLICATIONS);
  if (rows.length === 0) return { items: [], total };

  const jobIds = rows.map((row) => row.canonicalJobId);
  const jobs = await loadVisibleJobs(ctx.db, userId, jobIds);
  const links = await loadJobLinks(ctx.db, userId, jobIds);
  const latest = await loadLatestSearchRun(ctx.db, userId);
  const scores = new Map<string, number>();
  if (latest !== null) {
    const scored = await ctx.db
      .select({ jobId: searchResults.canonicalJobId, score: searchResults.score })
      .from(searchResults)
      .where(
        and(
          eq(searchResults.runId, latest.id),
          eq(searchResults.userId, userId),
          inArray(searchResults.canonicalJobId, jobIds),
        ),
      );
    for (const row of scored) scores.set(row.jobId, row.score);
  }

  // Whether Auto apply could send it instead: only worth asking while the switch can act at all.
  const standing = await usableStandingConsent(
    ctx.db,
    userId,
    await loadAutoApplySetting(ctx.db, userId),
    now,
  );
  const facts = await loadPolicyFacts(ctx.db, ctx);
  const switchCanSend =
    standing !== null && facts.submissionsEnabled && !facts.killSwitch.global && !facts.writesKillSwitch;
  const profile = switchCanSend ? await loadApprovedProfileData(ctx.db, userId) : null;

  const ranked: Ranked[] = [];
  for (const row of rows) {
    const job = jobs.get(row.canonicalJobId);
    if (job === undefined) continue;
    const label = links.get(job.id)?.routeLabel ?? null;
    const handoff = assessHandoff(ctx, job, label);
    const autoEligible =
      switchCanSend && standing !== null
        ? ((await assess(ctx, ctx.db, facts, row, standing.scope.cvAssetId, now, profile))?.eligible ?? false)
        : false;
    ranked.push({
      updatedAt: row.updatedAt.getTime(),
      item: {
        application: toApplication(row, job, label, now),
        handoff: handoff.ok ? handoff.handoff : null,
        handoffBlockedReason: handoff.ok ? null : handoff.reason,
        score: scores.get(job.id) ?? null,
        autoEligible,
      },
    });
  }
  ranked.sort(
    (a, b) =>
      Number(a.item.handoff === null) - Number(b.item.handoff === null) ||
      Number(a.item.autoEligible) - Number(b.item.autoEligible) ||
      (b.item.score ?? -1) - (a.item.score ?? -1) ||
      a.updatedAt - b.updatedAt ||
      a.item.application.id.localeCompare(b.item.application.id),
  );
  return { items: ranked.slice(0, MAX_GUIDED_ITEMS).map((entry) => entry.item), total };
}

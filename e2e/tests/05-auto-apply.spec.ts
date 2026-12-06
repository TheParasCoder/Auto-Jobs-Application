// Acceptance 4: an automatic run to the owned sample employer, after explicit approval, sends exactly
// one application and records exactly one confirmed receipt.
import type {
  Application,
  ApplicationDetail,
  AutoRun,
  AutoRunPreview,
  Counters,
  JobDetail,
  Receipt,
  SampleEmployerStats,
  SearchResultsPage,
} from '../support/api.ts';
import { waitFor } from '../support/api.ts';
import { e2eAccount, FIXTURES_ORIGIN, SAMPLE_EMPLOYER_KEY } from '../support/env.ts';
import { expect, test } from '../support/fixtures.ts';
import {
  onboardThroughApi,
  openPlace,
  reopenPanel,
  searchThroughApi,
  signInForApi,
} from '../support/flows.ts';

const TENANT = 'acme-demo';
/** The sample posting whose form resolves completely from the standard answers. */
const POSTING = 'se-1002';

async function employerStats(): Promise<SampleEmployerStats> {
  const response = await fetch(`${FIXTURES_ORIGIN}/sample-employer/__control`, {
    method: 'POST',
    headers: { authorization: `Bearer ${SAMPLE_EMPLOYER_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'stats' }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { stats: SampleEmployerStats }).stats;
}

test('auto-apply on the sample employer produces one confirmed receipt', async ({
  context,
  sidePanel,
  serviceWorker,
}, testInfo) => {
  const { api } = await signInForApi(context, sidePanel, serviceWorker, e2eAccount('auto', testInfo.retry));
  const cvId = await onboardThroughApi(api);

  // Find the sample employer's posting among the search results.
  const run = await searchThroughApi(api);
  const results = await api.get<SearchResultsPage>(`/v1/searches/${run.id}/results?limit=100`);
  let target: JobDetail | undefined;
  for (const item of results.items.filter((entry) => entry.match.autoEligible)) {
    const detail = await api.get<JobDetail>(`/v1/jobs/${item.job.id}`);
    if (
      detail.sources.some((source) => source.provider === 'sample_employer' && source.sourceJobId === POSTING)
    ) {
      target = detail;
      break;
    }
  }
  if (target === undefined) throw new Error(`${POSTING} is not among the auto-eligible results`);
  expect(target.autoEligibility.eligible).toBe(true);

  const application = await api.post<Application>(
    '/v1/applications',
    { jobId: target.id },
    { expect: [200, 201] },
  );
  const prepared = await api.post<ApplicationDetail>(`/v1/applications/${application.id}/draft`, {});
  expect(prepared.status).toBe('draft_ready');

  // The consent screen's content: exactly this application, to the sample employer.
  const preview = await api.post<AutoRunPreview>('/v1/auto-runs/preview', {
    applicationIds: [application.id],
  });
  expect(preview.eligible.map((item) => [item.applicationId, item.provider, item.tenant])).toEqual([
    [application.id, 'sample_employer', TENANT],
  ]);
  expect(preview.consent.textVersion.length).toBeGreaterThan(0);

  const before = await employerStats();
  const started = await api.post<AutoRun>(
    '/v1/auto-runs',
    {
      applicationIds: [application.id],
      cvAssetId: cvId,
      perRunCap: Math.min(5, preview.caps.perRun),
      perDayCap: preview.caps.perDay,
      expiresAt: preview.defaultExpiresAt,
      consent: { textVersion: preview.consent.textVersion, acknowledged: true },
    },
    { expect: [201] },
  );
  expect(started.items.map((item) => item.applicationId)).toEqual([application.id]);

  // The stack's worker sends it; the run completes with one send.
  const finished = await waitFor(
    'the automatic run to finish',
    () => api.get<AutoRun>(`/v1/auto-runs/${started.id}`),
    (value) => !['active', 'stopping'].includes(value.status),
    { timeoutMs: 60_000 },
  );
  expect(finished).toMatchObject({ status: 'completed', sentCount: 1 });

  const after = await api.get<ApplicationDetail>(`/v1/applications/${application.id}`);
  expect(after.status).toBe('submitted');
  expect(after.submittedAt).not.toBeNull();
  const receipt = await api.get<Receipt>(`/v1/applications/${application.id}/receipt`);
  expect(receipt).toMatchObject({ provider: 'sample_employer', tenant: TENANT });
  expect(receipt.providerReceiptId.length).toBeGreaterThan(0);
  expect(receipt.summary).toMatchObject({ sourceJobId: POSTING, cvAssetId: cvId });
  // No answer value or contact detail is kept with the receipt.
  expect(JSON.stringify(receipt)).not.toMatch(/asha|98765|10[,.]?000/i);

  // The employer accepted exactly one application.
  const stats = await employerStats();
  expect(stats.acceptedTotal - before.acceptedTotal).toBe(1);
  expect(stats.totalPosts - before.totalPosts).toBe(1);
  const counters = await api.get<Counters>('/v1/counters');
  expect(counters.applications).toMatchObject({ confirmedSubmitted: 1, manuallyReported: 0 });

  // The panel lists it as sent.
  await reopenPanel(sidePanel);
  if (!(await openPlace(sidePanel, /applied|applications|history/i))) {
    testInfo.annotations.push({
      type: 'ui',
      description: 'no "Applied" control found; checked through the API only',
    });
    return;
  }
  await openPlace(sidePanel, /history/i);
  await expect(sidePanel.getByText(target.company).first()).toBeVisible({ timeout: 20_000 });
});

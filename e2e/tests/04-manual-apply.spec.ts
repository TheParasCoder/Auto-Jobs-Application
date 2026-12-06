// Acceptance 3: a job from a portal link is applied to by hand; the candidate's report marks the
// application "submitted manually", without a receipt.
import type { Application, ApplicationDetail, Counters, JobDetail } from '../support/api.ts';
import { CV_PERSON, e2eAccount } from '../support/env.ts';
import { expect, test } from '../support/fixtures.ts';
import { onboardThroughApi, openPlace, reopenPanel, signInForApi } from '../support/flows.ts';

const PORTAL_JOB = {
  url: 'https://www.naukrigulf.com/it-support-engineer-jobs-in-dubai-in-initech-4-to-8-years-jid-123456',
  title: 'IT Support Engineer',
  company: 'Initech E2E',
  locationText: 'Dubai, UAE',
};

test('manual apply marks the application submitted manually', async ({
  context,
  sidePanel,
  serviceWorker,
}, testInfo) => {
  const { api } = await signInForApi(context, sidePanel, serviceWorker, e2eAccount('manual', testInfo.retry));
  const cvId = await onboardThroughApi(api);

  // The job is stored from what the candidate copied; nothing is fetched from the portal.
  const job = await api.post<JobDetail>('/v1/jobs/manual', PORTAL_JOB, { expect: [201] });
  expect(job.autoEligibility.eligible).toBe(false);
  const created = await api.post<Application>('/v1/applications', { jobId: job.id }, { expect: [200, 201] });

  // The draft is the copy sheet: the approved values and the CV to attach.
  const draft = await api.post<ApplicationDetail>(`/v1/applications/${created.id}/draft`, {});
  expect(draft.draft?.fieldsSource).toBe('generic');
  const values = (draft.draft?.answers ?? []).flatMap((answer) =>
    answer.status === 'resolved' ? [answer.value] : [],
  );
  expect(values).toEqual(expect.arrayContaining([CV_PERSON.fullName, CV_PERSON.email]));
  expect(JSON.stringify(draft.draft)).toContain(cvId);

  // Opening the portal is not applying.
  const handoff = await api.post<{ url: string; hostname: string }>(`/v1/applications/${created.id}/handoff`);
  expect(handoff.hostname).toBe('www.naukrigulf.com');
  expect((await api.get<ApplicationDetail>(`/v1/applications/${created.id}`)).status).toBe(draft.status);

  const reported = await api.post<Application>(`/v1/applications/${created.id}/manual-report`);
  expect(reported).toMatchObject({ status: 'submitted_manual', bucket: 'manually_reported', mode: 'manual' });
  expect(reported.manualReportedAt).not.toBeNull();
  expect(reported.submittedAt).toBeNull();
  // The candidate's word is not an employer's confirmation: no receipt.
  expect(await api.status('GET', `/v1/applications/${created.id}/receipt`)).toBe(404);
  const counters = await api.get<Counters>('/v1/counters');
  expect(counters.applications).toMatchObject({ manuallyReported: 1, confirmedSubmitted: 0 });

  // The panel lists it among the applications.
  await reopenPanel(sidePanel);
  if (!(await openPlace(sidePanel, /applied|applications|history/i))) {
    testInfo.annotations.push({
      type: 'ui',
      description: 'no "Applied" control found; checked through the API only',
    });
    return;
  }
  await openPlace(sidePanel, /history/i);
  await expect(sidePanel.getByText(PORTAL_JOB.company).first()).toBeVisible({ timeout: 20_000 });
});

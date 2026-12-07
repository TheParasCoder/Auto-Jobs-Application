// The main journey, clicked through the side panel exactly like a candidate (owner feedback 2):
// sign in -> upload the CV -> check details -> job wishes -> Find jobs with the Auto apply switch on ->
// one answer saved for later lets Auto apply send to the sample employer (with a receipt) -> guided
// apply on another site -> record the outcome. The API is only read, to check what the panel did.
import type { Page } from '@playwright/test';

import type { Application, Counters, Receipt, SampleEmployerStats } from '../support/api.ts';
import { Api, waitFor } from '../support/api.ts';
import { CV_FILE, e2eAccount, FIXTURES_ORIGIN, SAMPLE_EMPLOYER_KEY } from '../support/env.ts';
import { expect, test } from '../support/fixtures.ts';
import { signInThroughAuthWindow } from '../support/flows.ts';

interface HomeSummary {
  journeyStep: string;
  nextAction: { kind: string; count: number };
  outcomes: Record<string, number>;
}

async function employerStats(): Promise<SampleEmployerStats> {
  const response = await fetch(`${FIXTURES_ORIGIN}/sample-employer/__control`, {
    method: 'POST',
    headers: { authorization: `Bearer ${SAMPLE_EMPLOYER_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'stats' }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { stats: SampleEmployerStats }).stats;
}

const main = (panel: Page) => panel.getByRole('main');
const tab = (panel: Page, name: string) =>
  panel.getByRole('navigation', { name: 'Sections' }).getByRole('tab', { name });

test('the whole journey: sign in, CV, wishes, search with Auto apply, guided apply, outcome', async ({
  context,
  sidePanel: panel,
  serviceWorker,
}, testInfo) => {
  test.setTimeout(300_000);
  const account = e2eAccount('journey', testInfo.retry);

  // 1 Sign in, through Chrome's own auth window.
  await expect(panel.getByText('Step 1 of 8')).toBeVisible();
  const session = await signInThroughAuthWindow(context, panel, serviceWorker, account);
  const api = new Api(session.accessToken);
  // Job sites are never contacted from the test: every https page opens as a stub.
  await context.route(/^https:\/\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Job page</h1>' }),
  );

  // 2 Upload the CV: the first unfinished step opens by itself.
  await expect(panel.getByRole('heading', { name: 'Upload your CV' })).toBeVisible();
  await panel.locator('input[type=file]').setInputFiles(CV_FILE);

  // 3 Check details: take what was read, then approve.
  await panel.getByRole('button', { name: 'Use these details' }).click({ timeout: 60_000 });
  await panel.getByRole('button', { name: 'Looks good' }).click();

  // 4 Job wishes.
  await panel.getByRole('button', { name: /Add Network Engineer/ }).click();
  await panel.getByRole('button', { name: /Add IT Support Engineer/ }).click();
  for (const city of ['Dubai', 'Abu Dhabi']) {
    await panel.getByLabel('Country', { exact: true }).selectOption({ label: 'United Arab Emirates' });
    await panel.getByLabel('City (optional)').fill(city);
    await panel.getByRole('button', { name: 'Add place' }).click();
    await expect(panel.getByText(`${city}, United Arab Emirates`, { exact: true })).toBeVisible();
  }
  await panel.getByRole('button', { name: 'Hybrid' }).click();
  await panel.getByRole('button', { name: 'On-site' }).click();
  await panel.getByRole('button', { name: 'Full-time' }).click();
  await panel.getByRole('spinbutton', { name: 'Amount', exact: true }).fill('10000');
  await panel.getByLabel('Currency', { exact: true }).first().selectOption('AED');
  await panel.getByRole('button', { name: 'Save salary' }).click();
  await expect(panel.getByText(/Saved AED\s10,000/)).toBeVisible();
  await panel.getByRole('button', { name: '1 month' }).click();
  await panel
    .getByRole('group', { name: /move to another/ })
    .getByRole('button', { name: 'Yes' })
    .click();
  await panel
    .getByRole('group', { name: /Move to Dubai/ })
    .getByRole('button', { name: 'Yes' })
    .click();
  await panel
    .getByRole('group', { name: /Move to Abu Dhabi/ })
    .getByRole('button', { name: 'Yes' })
    .click();
  await panel.getByRole('button', { name: 'I need a visa' }).click();
  await panel.getByRole('button', { name: 'Save and finish' }).click();

  // Home: "You are here" is Find jobs, with one big button for it.
  await expect(main(panel).getByText('Step 5 of 8')).toBeVisible({ timeout: 20_000 });
  await expect(main(panel).getByRole('heading', { name: 'Find new jobs' })).toBeVisible();

  // 5 Find jobs with the Auto apply switch on (its permission screen first).
  await main(panel).getByRole('button', { name: 'Find jobs' }).click();
  await panel.getByRole('switch', { name: 'Auto apply' }).click();
  await panel.getByRole('checkbox', { name: /I have read this/ }).check();
  await panel.getByRole('button', { name: 'Turn on Auto apply' }).click();
  await expect(panel.getByRole('switch', { name: 'Auto apply' })).toHaveAttribute('aria-checked', 'true');
  const before = await employerStats();
  await panel.getByRole('button', { name: 'Find jobs', exact: true }).click();
  await expect(panel.getByRole('heading', { name: /Your matches/ })).toBeVisible({ timeout: 60_000 });

  // The background preparation ends with jobs that need one answer (the salary asks for base pay).
  const home = await waitFor(
    'the drafts to be prepared',
    () => api.get<HomeSummary>('/v1/home'),
    (summary) => !['wait_for_search', 'wait_for_drafts'].includes(summary.nextAction.kind),
    { timeoutMs: 120_000, intervalMs: 1_000 },
  );
  expect(home.nextAction.kind).toBe('answer_questions');

  // 6 Apply: answer the salary once, saved for later. Auto apply then sends every sample employer
  // job it settles, and the other job sites wait for guided apply.
  await tab(panel, 'Home').click();
  await main(panel).getByRole('button', { name: 'Answer now' }).click();
  // Home opens the list, or the one job straight away. Any job that asks for the base pay will do.
  const back = main(panel).getByRole('button', { name: 'Back to my list' });
  const salary = panel.getByLabel(/^Your answer: Expected monthly salary \(AED, gross, base salary\)/);
  const salaryJob = main(panel)
    .getByRole('listitem')
    .filter({ hasText: 'It asks for a different kind of pay' })
    .first();
  await expect(back.or(salaryJob)).toBeVisible();
  if ((await back.isVisible()) && !(await salary.isVisible())) await back.click();
  if (!(await salary.isVisible())) {
    await salaryJob.getByRole('button', { name: /^Answer/ }).click();
  }
  await salary.fill('10000');
  await panel.getByRole('checkbox', { name: /Also save this answer.*Expected monthly salary/ }).check();
  await panel.getByRole('button', { name: /^Save answer\s*to Expected monthly salary/ }).click();

  const counters = await waitFor(
    'Auto apply to send to the sample employer',
    () => api.get<Counters>('/v1/counters'),
    (value) => value.applications.confirmedSubmitted >= 2,
    { timeoutMs: 120_000, intervalMs: 1_000 },
  );
  const sent = (await api.get<{ items: Application[] }>('/v1/applications?status=submitted&limit=50')).items;
  expect(sent.length).toBe(counters.applications.confirmedSubmitted);
  const receipt = await api.get<Receipt>(`/v1/applications/${sent[0]?.id ?? ''}/receipt`);
  expect(receipt).toMatchObject({ provider: 'sample_employer', tenant: 'acme-demo' });
  // Each one was sent exactly once.
  const after = await employerStats();
  expect(after.acceptedTotal - before.acceptedTotal).toBe(sent.length);

  // Guided apply for a job on another site: open its page, then "Done, next job".
  // Still on the job just answered: back to the list, like a candidate would.
  await back.click();
  await main(panel)
    .getByRole('button', { name: /^Apply to all ready/ })
    .click();
  await expect(main(panel).getByText(/^Job 1 of \d+$/)).toBeVisible();
  const opened = context.waitForEvent('page');
  await main(panel).getByRole('button', { name: 'Open application page' }).click();
  await (await opened).close();
  await main(panel).getByRole('button', { name: 'Done, next job' }).click();
  await expect(main(panel).getByText(/^(Job 2 of \d+|All \d+ jobs seen)$/)).toBeVisible();
  await main(panel)
    .getByRole('button', { name: /Stop and go back|Back to my list/ })
    .click();
  await expect
    .poll(async () => (await api.get<Counters>('/v1/counters')).applications.manuallyReported)
    .toBe(1);

  // 7 Track and 8 Outcome: History lists what was sent; one tap records the interview.
  await panel.getByRole('tab', { name: /History/ }).click();
  await expect(main(panel).getByText('Sent (confirmed by employer)').first()).toBeVisible();
  await main(panel)
    .getByRole('button', { name: /^Interview\b/ })
    .first()
    .click();
  await expect.poll(async () => (await api.get<HomeSummary>('/v1/home')).outcomes['interview']).toBe(1);
  await tab(panel, 'Home').click();
  await expect(main(panel).getByText('1 interview')).toBeVisible();
});

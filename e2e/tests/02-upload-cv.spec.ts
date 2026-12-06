// Acceptance 1 (second half): the synthetic CV is uploaded from the panel, parsed by the worker, and
// what was read is shown with the evidence for it.
import type { ProfileState, Resume, ResumeExtraction } from '../support/api.ts';
import { waitFor } from '../support/api.ts';
import { CV_FILE, CV_PERSON, e2eAccount } from '../support/env.ts';
import { expect, test } from '../support/fixtures.ts';
import { openPlace, signInForApi } from '../support/flows.ts';

test('upload the synthetic CV and see the parsed details', async ({
  context,
  sidePanel,
  serviceWorker,
}, testInfo) => {
  const { api } = await signInForApi(context, sidePanel, serviceWorker, e2eAccount('upload', testInfo.retry));

  // A new account starts at the CV step; the upload is a real file input (picker or drop zone).
  const fileInput = sidePanel.locator('input[type="file"]').first();
  if ((await fileInput.count()) === 0) await openPlace(sidePanel, /profile|cv|upload/i);
  await expect(fileInput).toBeAttached({ timeout: 15_000 });
  await fileInput.setInputFiles(CV_FILE);

  // The worker scans and parses it in the background (isolated parser process).
  const resume = await waitFor(
    'the uploaded CV to be parsed',
    async () => (await api.get<{ items: Resume[] }>('/v1/resumes')).items,
    (items) => items.some((item) => item.status === 'parsed'),
    { timeoutMs: 60_000 },
  ).then((items) => items.find((item) => item.status === 'parsed'));
  if (resume === undefined) throw new Error('no parsed CV');

  const extraction = await api.get<ResumeExtraction>(`/v1/resumes/${resume.id}/extraction`);
  expect(extraction.proposalStatus).toBe('pending');
  const { contact, roles } = extraction.data;
  expect(contact.fullName.value).toBe(CV_PERSON.fullName);
  expect(contact.email.value).toBe(CV_PERSON.email);
  expect(contact.phone.value).toBe(CV_PERSON.phone);
  // Every value points at the line of the CV it came from.
  for (const field of [contact.fullName, contact.email, contact.phone]) {
    expect(field.origin).toBe('extracted');
    expect(field.evidence[0]?.text).toContain(String(field.value));
  }
  expect(roles.map((role) => role.title)).toEqual(
    expect.arrayContaining(['Network Engineer', 'IT Support Engineer']),
  );
  // A parsed CV is a proposal for the candidate to review, not yet the profile.
  const profile = await api.get<ProfileState>('/v1/profile');
  expect(profile.pendingProposals.map((item) => item.resumeId)).toContain(resume.id);

  // The panel shows what was read, without a reload (it follows the CV's progress).
  await expect(sidePanel.getByText(CV_PERSON.email).first()).toBeVisible({ timeout: 30_000 });
  await expect(sidePanel.getByText(CV_PERSON.fullName).first()).toBeVisible();
});

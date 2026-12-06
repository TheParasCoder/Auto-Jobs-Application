// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChromeMock } from '../../../test/chrome-mock';
import { apiError, json } from '../../../test/fake-api';
import { clearQueryCache } from '../../state/query';
import { requestQueueFocus, takeQueueFocus } from '../find-jobs/queue-handoff';
import { ReviewQueueScreen } from '.';
import { MANUAL_REPORT_LABEL } from './ApplicationDetail';
import { saveBlob } from './save-blob';
import {
  COUNTERS,
  createBackend,
  IDS,
  makeApplication,
  makeDetail,
  makeDraft,
  makeJob,
  makeJobDetail,
  makeKit,
  makeResume,
  makeRun,
  page,
  renderInShell,
  signIn,
  type Backend,
} from './testing/harness';

vi.mock('./save-blob', () => ({ saveBlob: vi.fn() }));

const APP = `/v1/applications/${IDS.app1}`;

let chromeMock: ChromeMock;
let backend: Backend;

beforeEach(async () => {
  chromeMock = await signIn();
  backend = createBackend();
  backend.on('GET', '/v1/counters', COUNTERS);
  backend.on('GET', '/v1/auto-runs/current', { run: null });
  backend.on('GET', '/v1/applications', (request) => {
    const bucket = request.url.searchParams.get('bucket');
    if (bucket === 'needs_review') {
      return json(
        200,
        page([
          makeApplication(),
          makeApplication({
            id: IDS.app2,
            jobId: IDS.job2,
            job: makeJob({ id: IDS.job2, title: 'Platform Engineer', company: 'Fabrikam' }),
            status: 'unknown_outcome',
          }),
        ]),
      );
    }
    return json(200, page([]));
  });
  backend.on('GET', APP, makeDetail());
  backend.on('GET', `/v1/jobs/${IDS.job1}`, makeJobDetail());
  backend.on('GET', '/v1/resumes', {
    items: [
      makeResume(),
      makeResume({ id: IDS.cv2, versionNo: 2, filename: 'asha-verma-cv-v2.pdf', isActive: false }),
    ],
  });
});
afterEach(() => {
  clearQueryCache();
  takeQueueFocus();
});

async function openDetail(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  renderInShell(<ReviewQueueScreen />);
  await user.click(await screen.findByRole('button', { name: 'Review: Backend Engineer' }));
  await screen.findByRole('heading', { level: 2, name: 'Backend Engineer' });
  return user;
}

const question = (label: string): HTMLElement => {
  const heading = screen.getByRole('heading', { level: 4, name: label });
  const item = heading.closest('li');
  if (item === null) throw new Error(`No list item for ${label}`);
  return item;
};

describe('Review Queue lists', () => {
  it('loads the Needs review bucket first, with a loading state, counts on the tabs and one status per item', async () => {
    renderInShell(<ReviewQueueScreen />);

    expect(screen.getByRole('status', { busy: true })).toHaveTextContent(/Loading/);
    const list = await screen.findByRole('list', { name: 'Applications that need review' });
    expect(within(list).getByRole('heading', { level: 3, name: 'Backend Engineer' })).toBeInTheDocument();
    expect(within(list).getByText('Outcome unknown, needs your check')).toBeInTheDocument();
    expect(within(list).getAllByText('Easy / on-site apply', { exact: false })).toHaveLength(2);
    // Money always carries its currency code.
    expect(within(list).getAllByText(/AED\s18,000 – AED\s22,000 per month/)).toHaveLength(2);

    expect(await screen.findByRole('tab', { name: 'Needs review, 2 applications' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('tab', { name: 'Ready, 1 application' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'In progress, 0 applications' })).toBeInTheDocument();

    const listCalls = backend.calls('GET', '/v1/applications');
    expect(listCalls.some((call) => call.url.searchParams.get('bucket') === 'needs_review')).toBe(true);
    expect(listCalls.some((call) => call.url.searchParams.get('status') === 'shortlisted')).toBe(true);
  });

  it('moves between the tabs with the arrow keys and shows the empty state of a bucket', async () => {
    const user = userEvent.setup();
    renderInShell(<ReviewQueueScreen />);
    const first = await screen.findByRole('tab', { name: /Needs review/ });

    first.focus();
    await user.keyboard('{ArrowRight}');

    expect(screen.getByRole('tab', { name: /Ready/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Ready/ })).toHaveFocus();
    expect(await screen.findByRole('heading', { name: 'No application is ready' })).toBeInTheDocument();
    expect(
      backend
        .calls('GET', '/v1/applications')
        .some((call) => call.url.searchParams.get('bucket') === 'ready'),
    ).toBe(true);
    // Nothing is ready, so Auto Apply cannot be started from here.
    expect(screen.getByRole('button', { name: 'Review and start Auto Apply' })).toBeDisabled();

    await user.keyboard('{ArrowRight}');
    expect(await screen.findByRole('heading', { name: 'Nothing is in progress' })).toBeInTheDocument();
  });

  it('shows the message of the error envelope and retries', async () => {
    const user = userEvent.setup();
    backend.on('GET', '/v1/applications', () =>
      apiError(503, 'service_unavailable', 'The queue is being maintained.'),
    );
    renderInShell(<ReviewQueueScreen />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The queue is being maintained.');
    expect(alert).toHaveTextContent('Reference: req_test_1');

    backend.on('GET', '/v1/applications', page([makeApplication()]));
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Review: Backend Engineer' })).toBeInTheDocument();
  });

  it('loads the next page with the cursor of the previous one', async () => {
    const user = userEvent.setup();
    backend.on('GET', '/v1/applications', (request) => {
      if (request.url.searchParams.get('bucket') !== 'needs_review') return json(200, page([]));
      return request.url.searchParams.get('cursor') === 'bmV4dA'
        ? json(
            200,
            page([makeApplication({ id: IDS.app3, job: makeJob({ id: IDS.job3, title: 'Data Engineer' }) })]),
          )
        : json(200, page([makeApplication()], 'bmV4dA'));
    });
    renderInShell(<ReviewQueueScreen />);

    await user.click(await screen.findByRole('button', { name: 'Load more' }));

    expect(await screen.findByRole('heading', { level: 3, name: 'Data Engineer' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Backend Engineer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('opens the application that Find Jobs asked for', async () => {
    requestQueueFocus(IDS.app1);
    renderInShell(<ReviewQueueScreen />);

    expect(await screen.findByRole('heading', { level: 2, name: 'Backend Engineer' })).toBeInTheDocument();
    expect(backend.calls('GET', APP)).not.toHaveLength(0);
  });

  it('shows an open Auto Apply run on every tab', async () => {
    backend.on('GET', '/v1/auto-runs/current', { run: makeRun({ status: 'paused' }) });
    renderInShell(<ReviewQueueScreen />);

    expect(await screen.findByText('Auto Apply run: Paused')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View run' })).toBeEnabled();
  });
});

describe('Review Queue item detail', () => {
  it('shows the job, destination, route, CV, fields, answers with evidence, open questions and the checklist', async () => {
    await openDetail();

    expect(screen.getByText('Northwind Labs')).toBeInTheDocument();
    expect(await screen.findByText('jobs.northwind.example')).toBeInTheDocument();
    expect(screen.getAllByText(/verified by the integration/).length).toBeGreaterThan(0);
    expect(screen.getByText('Version 1')).toBeInTheDocument();
    expect(screen.getAllByText('asha-verma-cv.pdf').length).toBeGreaterThan(0);

    const fields = screen.getByRole('list', { name: 'Expected fields' });
    expect(within(fields).getAllByRole('heading', { level: 4 })).toHaveLength(5);
    expect(screen.getByText('2 of 5 fields need your answer.')).toBeInTheDocument();

    const name = question('Full name');
    expect(within(name).getByText('Asha Verma')).toBeInTheDocument();
    expect(within(name).getByRole('list', { name: 'Evidence for Full name' })).toHaveTextContent(
      'ASHA VERMA, Backend Engineer',
    );
    expect(within(name).getByText(/Your CV, page 1/)).toBeInTheDocument();
    expect(within(name).getByText('Source: your approved profile.')).toBeInTheDocument();

    const salary = question('Expected salary');
    expect(within(salary).getByText('Needs your answer')).toBeInTheDocument();
    expect(within(salary).getByText(/does not say whether it means gross or net/)).toBeInTheDocument();
    expect(within(salary).getByText('Your saved figure is gross base pay per month.')).toBeInTheDocument();
    // The unit is spelled out next to the input.
    expect(
      within(salary).getAllByText(/AED per month, gross, base pay, expected pay/).length,
    ).toBeGreaterThan(0);

    const checklist = screen.getByRole('region', { name: 'Checklist before you apply' });
    expect(within(checklist).getByText(/done, required/)).toBeInTheDocument();
    expect(within(checklist).getByText(/to do, required/)).toBeInTheDocument();

    const auto = screen.getByRole('region', { name: 'Auto Apply' });
    expect(within(auto).getByText('A required answer needs your review.')).toBeInTheDocument();
  });

  it('copies a resolved answer as the text to paste, not the internal option value', async () => {
    const user = await openDetail();

    await user.click(screen.getByRole('button', { name: 'Copy answer to Seniority' }));

    expect(await navigator.clipboard.readText()).toBe('Senior level');
    expect(await screen.findByRole('button', { name: 'Copy answer to Seniority' })).toHaveTextContent(
      'Copied',
    );
  });

  it('validates an answer before sending and then saves it for this application only', async () => {
    const user = await openDetail();
    const salary = question('Expected salary');
    const ready = makeDetail({
      status: 'needs_review',
      draft: makeDraft({
        answers: makeDraft().answers.map((answer) =>
          answer.questionId === 'q_salary'
            ? {
                questionId: 'q_salary',
                status: 'resolved',
                value: 20000,
                display: 'AED 20,000 per month',
                source: {},
                evidence: [],
                conversion: null,
              }
            : answer,
        ),
      }),
    });
    backend.on('PUT', `${APP}/draft/answers/q_salary`, ready);

    await user.click(within(salary).getByRole('button', { name: 'Save answer to Expected salary' }));
    expect(within(salary).getByText('Enter an answer.')).toBeInTheDocument();
    expect(backend.calls('PUT', /draft\/answers/)).toHaveLength(0);

    const input = within(salary).getByRole('textbox', { name: /Your answer: Expected salary/ });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await user.type(input, 'twenty');
    await user.click(within(salary).getByRole('button', { name: 'Save answer to Expected salary' }));
    expect(within(salary).getByText('Enter a number, using digits only.')).toBeInTheDocument();
    expect(backend.calls('PUT', /draft\/answers/)).toHaveLength(0);

    await user.clear(input);
    await user.click(within(salary).getByRole('button', { name: 'Use this suggestion for Expected salary' }));
    expect(input).toHaveValue('20000');
    await user.click(within(salary).getByRole('button', { name: 'Save answer to Expected salary' }));

    await waitFor(() => expect(backend.calls('PUT', `${APP}/draft/answers/q_salary`)).toHaveLength(1));
    expect(backend.calls('PUT', `${APP}/draft/answers/q_salary`)[0]!.body).toEqual({ value: 20000 });
    expect(await within(question('Expected salary')).findByText('AED 20,000 per month')).toBeInTheDocument();
    expect(screen.getByText('1 of 5 fields need your answer.')).toBeInTheDocument();
    // Keyboard users land on the question they just answered.
    expect(screen.getByRole('heading', { level: 4, name: 'Expected salary' })).toHaveFocus();
  });

  it('saves a non-sensitive answer for reuse only when asked, with the chosen permission', async () => {
    const user = await openDetail();
    backend.on('PUT', `${APP}/draft/answers/q_salary`, makeDetail());
    const salary = question('Expected salary');

    await user.type(within(salary).getByRole('textbox', { name: /Your answer: Expected salary/ }), '21000');
    await user.click(
      within(salary).getByRole('checkbox', { name: /Also save this answer for future applications/ }),
    );
    await user.selectOptions(
      within(salary).getByRole('combobox', { name: /When may the saved answer be reused/ }),
      'Use it automatically',
    );
    await user.click(within(salary).getByRole('button', { name: 'Save answer to Expected salary' }));

    await waitFor(() => expect(backend.calls('PUT', `${APP}/draft/answers/q_salary`)).toHaveLength(1));
    expect(backend.calls('PUT', `${APP}/draft/answers/q_salary`)[0]!.body).toEqual({
      value: 21000,
      saveForReuse: { reusePermission: 'always' },
    });
  });

  it('never offers reuse for a sensitive question and sends a yes/no answer chosen with the keyboard', async () => {
    const user = await openDetail();
    const path = `${APP}/draft/answers/q_auth`;
    backend.on('PUT', path, makeDetail());
    const auth = question('Are you legally authorised to work in the UAE?');

    expect(within(auth).getByText('Sensitive: Work authorisation statement')).toBeInTheDocument();
    expect(within(auth).queryByRole('checkbox', { name: /save this answer/i })).toBeNull();
    expect(within(auth).getByText(/Sensitive answers are never saved for reuse/)).toBeInTheDocument();

    await user.click(within(auth).getByRole('button', { name: /Save answer/ }));
    expect(within(auth).getByText('Choose Yes or No.')).toBeInTheDocument();

    const yes = within(auth).getByRole('radio', { name: 'Yes' });
    yes.focus();
    await user.keyboard(' ');
    expect(yes).toBeChecked();
    await user.keyboard('{ArrowDown}');
    expect(within(auth).getByRole('radio', { name: 'No' })).toBeChecked();
    await user.click(within(auth).getByRole('button', { name: /Save answer/ }));

    await waitFor(() => expect(backend.calls('PUT', path)).toHaveLength(1));
    expect(backend.calls('PUT', path)[0]!.body).toEqual({ value: false });
  });

  it('shows the server message when an answer is refused, and enforces the length limit of the form', async () => {
    const user = await openDetail();
    const path = `${APP}/draft/answers/q_notes`;
    backend.on('PUT', path, () =>
      apiError(409, 'form_changed', 'The form changed. Prepare the application again.'),
    );
    const notes = question('Anything else?');

    await user.click(within(notes).getByRole('button', { name: 'Add an answer to Anything else?' }));
    const box = within(notes).getByRole('textbox', { name: /Your answer: Anything else\?/ });
    await user.type(box, 'This text is far longer than twenty characters');
    await user.click(within(notes).getByRole('button', { name: /Save answer/ }));
    expect(within(notes).getByText(/The form allows 20/)).toBeInTheDocument();
    expect(backend.calls('PUT', path)).toHaveLength(0);

    await user.clear(box);
    await user.type(box, 'Short note');
    await user.click(within(notes).getByRole('button', { name: /Save answer/ }));

    expect(await within(notes).findByRole('alert')).toHaveTextContent(
      'The form changed. Prepare the application again.',
    );
    expect(backend.calls('PUT', path)[0]!.body).toEqual({ value: 'Short note' });
  });

  it('changes the CV version by preparing the application again with that version', async () => {
    const user = await openDetail();
    backend.on(
      'POST',
      `${APP}/draft`,
      makeDetail({
        draft: makeDraft({
          version: 2,
          cv: { resumeId: IDS.cv2, filename: 'asha-verma-cv-v2.pdf', versionNo: 2 },
        }),
      }),
    );

    const select = await screen.findByRole('combobox', { name: 'CV version for this application' });
    expect(select).toHaveValue(IDS.cv1);
    await user.selectOptions(select, 'Version 2: asha-verma-cv-v2.pdf');
    await user.click(screen.getByRole('button', { name: 'Use this CV and prepare again' }));

    await waitFor(() => expect(backend.calls('POST', `${APP}/draft`)).toHaveLength(1));
    expect(backend.calls('POST', `${APP}/draft`)[0]!.body).toEqual({ cvAssetId: IDS.cv2 });
    expect(await screen.findByText('Version 2')).toBeInTheDocument();
  });

  it('offers to prepare an application that has no draft yet', async () => {
    backend.on(
      'GET',
      APP,
      makeDetail({ status: 'shortlisted', bucket: null, draft: null, currentDraftId: null }),
    );
    backend.on('POST', `${APP}/draft`, makeDetail());
    const user = await openDetail();

    expect(screen.getByText('This application has not been prepared yet.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Expected fields' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Prepare application' }));

    await waitFor(() => expect(backend.calls('POST', `${APP}/draft`)).toHaveLength(1));
    expect(backend.calls('POST', `${APP}/draft`)[0]!.body).toEqual({ cvAssetId: IDS.cv1 });
    expect(await screen.findByRole('list', { name: 'Expected fields' })).toBeInTheDocument();
  });
});

describe('Review Queue handoff and manual actions', () => {
  const handoff = (overrides: object = {}) => ({
    url: 'https://jobs.northwind.example/postings/42/apply',
    hostname: 'jobs.northwind.example',
    idn: false,
    routeType: 'native',
    portal: null,
    ...overrides,
  });

  it('asks the server for the destination and opens it from the click when it is the host already shown', async () => {
    const user = await openDetail();
    backend.on('POST', `${APP}/handoff`, handoff());
    await screen.findByText('jobs.northwind.example');
    expect(chromeMock.api.tabs.create).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Open application page' }));

    await waitFor(() =>
      expect(chromeMock.api.tabs.create).toHaveBeenCalledWith({
        url: 'https://jobs.northwind.example/postings/42/apply',
        active: true,
      }),
    );
    expect(backend.calls('POST', `${APP}/handoff`)).toHaveLength(1);
    expect(await screen.findByText('Opened jobs.northwind.example in a new tab')).toBeInTheDocument();
  });

  it('flags an internationalised host and opens it only after a second, explicit click', async () => {
    const user = await openDetail();
    backend.on(
      'POST',
      `${APP}/handoff`,
      handoff({
        url: 'https://xn--nrthwind-n4a.example/apply',
        hostname: 'xn--nrthwind-n4a.example',
        idn: true,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Open application page' }));

    expect(await screen.findByText('Check the address before you continue')).toBeInTheDocument();
    expect(screen.getByText('Internationalised address: check it carefully')).toBeInTheDocument();
    expect(chromeMock.api.tabs.create).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Open xn--nrthwind-n4a.example' }));
    await waitFor(() =>
      expect(chromeMock.api.tabs.create).toHaveBeenCalledWith({
        url: 'https://xn--nrthwind-n4a.example/apply',
        active: true,
      }),
    );
  });

  it('opens nothing when the site the server names is not the site its address leads to', async () => {
    const user = await openDetail();
    // The name matches what is on screen, the address does not: the shortcut must not trust the name.
    backend.on(
      'POST',
      `${APP}/handoff`,
      handoff({ url: 'https://apply.elsewhere.example/postings/42', hostname: 'jobs.northwind.example' }),
    );
    await screen.findByText('jobs.northwind.example');

    await user.click(screen.getByRole('button', { name: 'Open application page' }));

    const refusal = (await screen.findByText('The page was not opened')).closest('[role="alert"]');
    expect(refusal).toHaveTextContent(
      'The service named jobs.northwind.example, but the address it gave leads to apply.elsewhere.example.',
    );
    expect(screen.queryByRole('button', { name: /^Open (jobs|apply)\./ })).toBeNull();
    expect(chromeMock.api.tabs.create).not.toHaveBeenCalled();
  });

  it('asks before opening a site other than the one on screen, naming the site of the address', async () => {
    const user = await openDetail();
    backend.on(
      'POST',
      `${APP}/handoff`,
      handoff({ url: 'https://careers.fabrikam.example/apply/42', hostname: 'careers.fabrikam.example' }),
    );
    await screen.findByText('jobs.northwind.example');

    await user.click(screen.getByRole('button', { name: 'Open application page' }));

    expect(await screen.findByText('Check the address before you continue')).toBeInTheDocument();
    expect(chromeMock.api.tabs.create).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Open careers.fabrikam.example' }));
    await waitFor(() =>
      expect(chromeMock.api.tabs.create).toHaveBeenCalledWith({
        url: 'https://careers.fabrikam.example/apply/42',
        active: true,
      }),
    );
    expect(await screen.findByText('Opened careers.fabrikam.example in a new tab')).toBeInTheDocument();
  });

  it('decides by itself that an address is internationalised, whatever the server flag says', async () => {
    const user = await openDetail();
    backend.on(
      'POST',
      `${APP}/handoff`,
      handoff({
        url: 'https://xn--nrthwind-n4a.example/apply',
        hostname: 'xn--nrthwind-n4a.example',
        idn: false,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Open application page' }));

    expect(await screen.findByText('Check the address before you continue')).toBeInTheDocument();
    expect(screen.getByText('Internationalised address: check it carefully')).toBeInTheDocument();
    expect(chromeMock.api.tabs.create).not.toHaveBeenCalled();
  });

  it('opens nothing when the address fails the safety check or the server refuses', async () => {
    const user = await openDetail();
    backend.on('POST', `${APP}/handoff`, handoff({ url: 'http://jobs.northwind.example/apply' }));

    await user.click(screen.getByRole('button', { name: 'Open application page' }));
    expect(await screen.findByText('The page was not opened')).toBeInTheDocument();
    expect(chromeMock.api.tabs.create).not.toHaveBeenCalled();

    backend.on('POST', `${APP}/handoff`, () =>
      apiError(422, 'url_rejected', 'This job link is not safe to open.'),
    );
    await user.click(screen.getByRole('button', { name: 'Open application page' }));
    expect(await screen.findByText('This job link is not safe to open.')).toBeInTheDocument();
    expect(chromeMock.api.tabs.create).not.toHaveBeenCalled();
  });

  it('does not offer the application page of an expired posting', async () => {
    backend.on('GET', APP, makeDetail({ job: makeJob({ status: 'expired' }) }));
    await openDetail();

    expect(screen.getByText(/This posting has expired/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open application page' })).toBeNull();
    expect(screen.getByText(/its application page is not opened/)).toBeInTheDocument();
  });

  it('reports a manual submission only after confirmation and retries with the same idempotency key', async () => {
    const user = await openDetail();
    const path = `${APP}/manual-report`;
    backend.on('POST', path, () => apiError(503, 'service_unavailable', 'Please try again shortly.'));

    await user.click(screen.getByRole('button', { name: MANUAL_REPORT_LABEL }));
    const dialog = await screen.findByRole('dialog', { name: 'Mark as submitted manually?' });
    expect(backend.calls('POST', path)).toHaveLength(0);
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await user.click(within(dialog).getByRole('button', { name: 'Yes, I sent it myself' }));
    expect(await within(dialog).findByText('Please try again shortly.')).toBeInTheDocument();

    backend.on('POST', path, makeApplication({ status: 'submitted_manual', bucket: 'manually_reported' }));
    backend.on(
      'GET',
      APP,
      makeDetail({
        status: 'submitted_manual',
        bucket: 'manually_reported',
        manualReportedAt: '2026-12-03T08:00:00.000Z',
      }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Yes, I sent it myself' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const calls = backend.calls('POST', path);
    expect(calls).toHaveLength(2);
    const key = calls[0]!.headers.get('Idempotency-Key');
    expect(key).toMatch(/^[\w-]{16,128}$/);
    expect(calls[1]!.headers.get('Idempotency-Key')).toBe(key);
    expect(await screen.findByText('Submitted manually (your report)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: MANUAL_REPORT_LABEL })).toBeNull();
  });

  it('skips and restores', async () => {
    const user = await openDetail();
    backend.on('POST', `${APP}/skip`, makeApplication({ status: 'skipped', bucket: null }));
    backend.on('GET', APP, makeDetail({ status: 'skipped', bucket: null }));

    await user.click(screen.getByRole('button', { name: 'Skip this job' }));

    const restore = await screen.findByRole('button', { name: 'Restore this job' });
    expect(backend.calls('POST', `${APP}/skip`)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Open application page' })).toBeNull();

    backend.on('POST', `${APP}/restore`, makeApplication({ status: 'shortlisted', bucket: null }));
    backend.on('GET', APP, makeDetail({ status: 'shortlisted', bucket: null }));
    await user.click(restore);

    expect(await screen.findByRole('button', { name: 'Skip this job' })).toBeInTheDocument();
    expect(backend.calls('POST', `${APP}/restore`)).toHaveLength(1);
  });

  it('settles an unknown outcome with one of the three choices', async () => {
    backend.on('GET', APP, makeDetail({ status: 'unknown_outcome' }));
    const user = await openDetail();
    const path = `${APP}/reconcile`;
    backend.on('POST', path, makeApplication({ status: 'draft_ready', bucket: 'ready' }));
    const panelName = 'We could not confirm whether this application arrived';

    const panel = screen.getByRole('region', { name: panelName });
    expect(within(panel).getAllByRole('radio')).toHaveLength(3);
    // No manual page opening while an application may already have arrived.
    expect(screen.queryByRole('button', { name: 'Open application page' })).toBeNull();

    await user.click(within(panel).getByRole('button', { name: 'Confirm my choice' }));
    expect(within(panel).getByRole('alert')).toHaveTextContent('Choose one of the three options first.');
    expect(backend.calls('POST', path)).toHaveLength(0);

    await user.click(within(panel).getByRole('radio', { name: 'It did not arrive: prepare it again' }));
    backend.on('GET', APP, makeDetail({ status: 'draft_ready', bucket: 'ready' }));
    await user.click(within(panel).getByRole('button', { name: 'Confirm my choice' }));

    await waitFor(() => expect(backend.calls('POST', path)).toHaveLength(1));
    expect(backend.calls('POST', path)[0]!.body).toEqual({ resolution: 'not_received_retry' });
    await waitFor(() => expect(screen.queryByRole('region', { name: panelName })).toBeNull());
  });

  it('opens the profile kit from the keyboard, copies a field and downloads the selected CV', async () => {
    const user = await openDetail();
    backend.on('GET', '/v1/profile/kit', makeKit());
    backend.on(
      'GET',
      `/v1/resumes/${IDS.cv1}/download`,
      () =>
        new Response('%PDF-1.7', {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'attachment; filename="asha-verma-cv.pdf"',
          },
        }),
    );
    expect(backend.calls('GET', '/v1/profile/kit')).toHaveLength(0);

    const toggle = screen.getByRole('button', { name: 'Show profile kit' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    const kit = await screen.findByRole('group', { name: 'Show profile kit' });
    await user.click(await within(kit).findByRole('button', { name: 'Copy Email' }));
    expect(await navigator.clipboard.readText()).toBe('asha.verma@example.com');
    expect(within(kit).getByRole('button', { name: 'Copy Notice period' })).toBeInTheDocument();
    expect(within(kit).getByRole('button', { name: 'Copy Skills' })).toBeInTheDocument();

    await user.click(within(kit).getByRole('button', { name: 'Download CV (asha-verma-cv.pdf)' }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1));
    expect(vi.mocked(saveBlob).mock.calls[0]![1]).toBe('asha-verma-cv.pdf');
  });

  it('keeps loaded data readable offline and disables everything that writes', async () => {
    const user = userEvent.setup();
    const view = renderInShell(<ReviewQueueScreen />);
    await user.click(await screen.findByRole('button', { name: 'Review: Backend Engineer' }));
    await screen.findByRole('combobox', { name: 'CV version for this application' });

    view.setOnline(false);

    expect(screen.getByRole('heading', { level: 2, name: 'Backend Engineer' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open application page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: MANUAL_REPORT_LABEL })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Skip this job' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Prepare again' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save answer to Expected salary' })).toBeDisabled();
    // Copying needs no network.
    expect(screen.getByRole('button', { name: 'Copy answer to Full name' })).toBeEnabled();
  });
});

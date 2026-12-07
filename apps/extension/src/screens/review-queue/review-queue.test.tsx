// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChromeMock } from '../../../test/chrome-mock';
import { apiError, json } from '../../../test/fake-api';
import { clearIntents, requestIntent } from '../../state/intents';
import { queryKey } from '../../state/api';
import { clearQueryCache, setQueryData } from '../../state/query';
import { requestQueueFocus, takeQueueFocus } from '../find-jobs/queue-handoff';
import { AppliedScreen, ReviewQueueScreen } from '.';
import { MANUAL_REPORT_LABEL } from './ApplicationDetail';
import { NOT_AVAILABLE_TEXT } from './AutoApplyReview';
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
  makeMe,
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

const platform = () =>
  makeApplication({
    id: IDS.app2,
    jobId: IDS.job2,
    job: makeJob({ id: IDS.job2, title: 'Platform Engineer', company: 'Fabrikam' }),
    status: 'unknown_outcome',
  });

beforeEach(async () => {
  chromeMock = await signIn();
  backend = createBackend();
  backend.on('GET', '/v1/counters', COUNTERS);
  backend.on('GET', '/v1/auto-runs/current', { run: null });
  backend.on('GET', '/v1/policy', {
    env: 'test',
    submissionsEnabled: false,
    killSwitch: { global: false, providers: [] },
    providers: [],
  });
  backend.on('GET', '/v1/applications', (request) => {
    const bucket = request.url.searchParams.get('bucket');
    if (bucket === 'needs_review') return json(200, page([makeApplication(), platform()]));
    return json(200, page([]));
  });
  backend.on('GET', APP, makeDetail());
  backend.on('GET', `/v1/applications/${IDS.app2}`, makeDetail({ ...platform(), draft: null }));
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
  clearIntents();
  takeQueueFocus();
});

/** Opens the application through the hand-over that Find Jobs and History use. */
async function openDetail(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  requestQueueFocus(IDS.app1);
  renderInShell(<ReviewQueueScreen />);
  await screen.findByRole('heading', { level: 2, name: 'Backend Engineer' });
  return user;
}

const question = (label: string): HTMLElement => {
  const heading = screen.getByRole('heading', { level: 4, name: label });
  const item = heading.closest('li');
  if (item === null) throw new Error(`No list item for ${label}`);
  return item;
};

const readyApp = (id: string, job: string, title: string, company: string) =>
  makeApplication({
    id,
    jobId: job,
    job: makeJob({ id: job, title, company }),
    status: 'draft_ready',
    bucket: 'ready',
  });

describe('Applied: To do', () => {
  it('loads every to-do list with a loading state, one status per card and one action', async () => {
    renderInShell(<ReviewQueueScreen />);

    expect(screen.getAllByRole('status', { busy: true }).length).toBeGreaterThan(0);
    const list = await screen.findByRole('list', { name: 'Waiting for you' });
    expect(within(list).getByRole('heading', { level: 3, name: 'Backend Engineer' })).toBeInTheDocument();
    for (const card of within(list).getAllByRole('listitem')) {
      const statuses = [...card.querySelectorAll('.jaa-badge')].filter((badge) =>
        badge.closest('p')?.textContent?.startsWith('Status:'),
      );
      expect(statuses).toHaveLength(1);
    }
    expect(within(list).getByText('Could not send')).toBeInTheDocument();
    // Money always carries its currency code.
    expect(within(list).getAllByText(/AED\s18,000 – AED\s22,000 per month/)).toHaveLength(2);

    // "Answer 2 questions" is read from the detail; the unclear one asks what happened.
    expect(
      await within(list).findByRole('button', { name: /^Answer 2 questions:?\s*Backend Engineer$/ }),
    ).toBeInTheDocument();
    expect(
      within(list).getByRole('button', { name: /^Tell us what happened:?\s*Platform Engineer$/ }),
    ).toBeInTheDocument();
    expect(within(list).getAllByRole('button')).toHaveLength(2);

    const listCalls = backend.calls('GET', '/v1/applications');
    for (const bucket of ['ready', 'needs_review', 'in_progress']) {
      expect(listCalls.some((call) => call.url.searchParams.get('bucket') === bucket)).toBe(true);
    }
    expect(listCalls.some((call) => call.url.searchParams.get('status') === 'shortlisted')).toBe(true);
  });

  it('opens the checklist of an application from its card', async () => {
    const user = userEvent.setup();
    renderInShell(<ReviewQueueScreen />);

    await user.click(
      await screen.findByRole('button', { name: /^Answer 2 questions:?\s*Backend Engineer$/ }),
    );

    expect(await screen.findByRole('heading', { level: 2, name: 'Backend Engineer' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Back to my list' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'My applications' })).toHaveFocus();
  });

  it('says "Apply now" on a ready card and offers to apply to all ready jobs', async () => {
    backend.on('GET', '/v1/applications', (request) =>
      json(
        200,
        page(
          request.url.searchParams.get('bucket') === 'ready'
            ? [readyApp(IDS.app1, IDS.job1, 'Backend Engineer', 'Northwind Labs')]
            : [],
        ),
      ),
    );
    renderInShell(<ReviewQueueScreen />);

    const list = await screen.findByRole('list', { name: 'Ready to apply' });
    expect(
      within(list).getByRole('button', { name: /^Apply now:?\s*Backend Engineer$/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply to all ready (1)' })).toBeEnabled();
  });

  it('shows a friendly empty state that leads to Find jobs', async () => {
    const user = userEvent.setup();
    backend.on('GET', '/v1/applications', page([]));
    const view = renderInShell(<ReviewQueueScreen />);

    expect(await screen.findByRole('heading', { name: 'You are all caught up' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Find jobs' }));
    expect(view.navigate).toHaveBeenCalledWith('find-jobs');
  });

  it('shows the message of the error envelope and retries', async () => {
    const user = userEvent.setup();
    backend.on('GET', '/v1/applications', (request) =>
      request.url.searchParams.get('bucket') === 'needs_review'
        ? apiError(503, 'service_unavailable', 'The queue is being maintained.')
        : json(200, page([])),
    );
    renderInShell(<ReviewQueueScreen />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The queue is being maintained.');
    expect(alert).toHaveTextContent('Reference: req_test_1');

    backend.on('GET', '/v1/applications', (request) =>
      json(200, page(request.url.searchParams.get('bucket') === 'needs_review' ? [makeApplication()] : [])),
    );
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Backend Engineer' })).toBeInTheDocument();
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

    await user.click(await screen.findByRole('button', { name: 'Show more' }));

    expect(await screen.findByRole('heading', { level: 3, name: 'Data Engineer' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Backend Engineer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('opens the application that Find Jobs asked for', async () => {
    requestQueueFocus(IDS.app1);
    renderInShell(<ReviewQueueScreen />);

    expect(await screen.findByRole('heading', { level: 2, name: 'Backend Engineer' })).toBeInTheDocument();
    expect(backend.calls('GET', APP)).not.toHaveLength(0);
  });

  it('shows an open automatic sending round above the lists', async () => {
    backend.on('GET', '/v1/auto-runs/current', { run: makeRun({ status: 'paused' }) });
    renderInShell(<ReviewQueueScreen />);

    expect(await screen.findByText('Sending automatically: Paused')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'See progress' })).toBeEnabled();
  });

  it('says kindly that automatic sending is not available, never as an error', async () => {
    backend.on('GET', '/v1/applications', (request) =>
      json(
        200,
        page(
          request.url.searchParams.get('bucket') === 'ready'
            ? [readyApp(IDS.app1, IDS.job1, 'Backend Engineer', 'Northwind Labs')]
            : [],
        ),
      ),
    );
    renderInShell(<ReviewQueueScreen />, {
      me: makeMe({ features: { submissionsEnabled: false, devAuth: false } }),
    });

    expect(await screen.findByText(NOT_AVAILABLE_TEXT)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Not available for these jobs' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check and send' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Applied: segments', () => {
  it('shows To do, Sending and Done with counts, moved through with the arrow keys', async () => {
    const user = userEvent.setup();
    backend.on('GET', '/v1/applications', (request) =>
      json(200, page(request.url.searchParams.get('bucket') === 'needs_review' ? [makeApplication()] : [])),
    );
    renderInShell(<AppliedScreen />);

    const todo = await screen.findByRole('tab', { name: 'To do, 3 applications' });
    expect(todo).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Sending, 0 applications' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Done, 0 applications' })).toBeInTheDocument();

    todo.focus();
    await user.keyboard('{ArrowRight}');
    const sending = screen.getByRole('tab', { name: /^Sending/ });
    expect(sending).toHaveAttribute('aria-selected', 'true');
    expect(sending).toHaveFocus();
    expect(await screen.findByRole('heading', { name: 'Nothing is being sent' })).toBeInTheDocument();

    await user.keyboard('{ArrowRight}');
    expect(await screen.findByRole('heading', { name: 'No applications yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Applied by you' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('opens on Done when the shell asks for History', async () => {
    renderInShell(<AppliedScreen />, { screen: 'history' });

    expect(await screen.findByRole('tab', { name: /^Done/ })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('heading', { name: 'No applications yet' })).toBeInTheDocument();
  });
});

describe('Apply to all ready, one by one', () => {
  const READY_2 = `/v1/applications/${IDS.app2}`;

  beforeEach(() => {
    // The walk follows the server's guided order (here: Backend first, then Platform).
    backend.on('GET', '/v1/applications/guided', {
      items: [
        readyApp(IDS.app1, IDS.job1, 'Backend Engineer', 'Northwind Labs'),
        readyApp(IDS.app2, IDS.job2, 'Platform Engineer', 'Fabrikam'),
      ].map((application) => ({
        application,
        handoff: null,
        handoffBlockedReason: null,
        score: 80,
        autoEligible: false,
      })),
      total: 2,
    });
    backend.on('GET', '/v1/applications', (request) =>
      json(
        200,
        page(
          request.url.searchParams.get('bucket') === 'ready'
            ? [
                readyApp(IDS.app1, IDS.job1, 'Backend Engineer', 'Northwind Labs'),
                readyApp(IDS.app2, IDS.job2, 'Platform Engineer', 'Fabrikam'),
              ]
            : [],
        ),
      ),
    );
    const resolvedDraft = makeDraft({
      status: 'ready',
      answers: makeDraft().answers.map((answer) =>
        answer.status === 'needs_review'
          ? {
              questionId: answer.questionId,
              status: 'resolved' as const,
              value: answer.questionId === 'q_auth' ? true : 20000,
              display: answer.questionId === 'q_auth' ? 'Yes' : 'AED 20,000 per month',
              source: {},
              evidence: [],
              conversion: null,
            }
          : answer,
      ),
    });
    backend.on('GET', APP, makeDetail({ status: 'draft_ready', bucket: 'ready', draft: resolvedDraft }));
    backend.on(
      'GET',
      READY_2,
      makeDetail({
        ...readyApp(IDS.app2, IDS.job2, 'Platform Engineer', 'Fabrikam'),
        draft: resolvedDraft,
      }),
    );
    backend.on('GET', `/v1/jobs/${IDS.job2}`, makeJobDetail({ id: IDS.job2 }));
    backend.on('POST', `${APP}/handoff`, {
      url: 'https://jobs.northwind.example/postings/42/apply',
      hostname: 'jobs.northwind.example',
      idn: false,
      routeType: 'native',
      portal: null,
    });
  });

  it('opens each job page from the click, offers the answers to copy and marks it sent on "Done"', async () => {
    const user = userEvent.setup();
    renderInShell(<ReviewQueueScreen />);
    backend.on('POST', `${APP}/manual-report`, makeApplication({ status: 'submitted_manual' }));

    await user.click(await screen.findByRole('button', { name: 'Apply to all ready (2)' }));

    expect(await screen.findByRole('heading', { level: 3, name: 'Backend Engineer' })).toHaveFocus();
    expect(screen.getByText('Job 1 of 2')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Jobs done' })).toHaveAttribute('aria-valuenow', '0');
    const answers = screen.getByRole('list', { name: 'Your answers' });
    expect(within(answers).getByRole('button', { name: 'Copy answer to Seniority' })).toBeEnabled();
    expect(within(answers).getByRole('button', { name: 'Copy answer to Expected salary' })).toBeEnabled();
    expect(chromeMock.api.tabs.create).not.toHaveBeenCalled();

    await screen.findByText('jobs.northwind.example');
    await user.click(screen.getByRole('button', { name: 'Open application page' }));
    await waitFor(() =>
      expect(chromeMock.api.tabs.create).toHaveBeenCalledWith({
        url: 'https://jobs.northwind.example/postings/42/apply',
        active: true,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Done, next job' }));

    expect(await screen.findByRole('heading', { level: 3, name: 'Platform Engineer' })).toBeInTheDocument();
    const calls = backend.calls('POST', `${APP}/manual-report`);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.get('Idempotency-Key')).toMatch(/^[\w-]{16,128}$/);
    expect(screen.getByText('Job 2 of 2')).toBeInTheDocument();

    // Skip changes nothing on the server.
    await user.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(await screen.findByRole('heading', { name: 'All done!' })).toHaveFocus();
    expect(screen.getByText('You applied to 1 job. Well done!')).toBeInTheDocument();
    expect(backend.calls('POST', `${READY_2}/manual-report`)).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Back to my list' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'My applications' })).toBeInTheDocument();
  });

  it('opens straight into guided mode when Home or the Jobs strip ask for it, in the guided order', async () => {
    backend.on('GET', '/v1/applications/guided', {
      items: [IDS.app2, IDS.app1].map((id) => ({
        application: readyApp(
          id,
          id === IDS.app1 ? IDS.job1 : IDS.job2,
          id === IDS.app1 ? 'Backend Engineer' : 'Platform Engineer',
          'Northwind Labs',
        ),
        handoff: null,
        handoffBlockedReason: null,
        score: null,
        autoEligible: false,
      })),
      total: 2,
    });
    requestIntent('guided');
    renderInShell(<ReviewQueueScreen />);
    expect(await screen.findByRole('heading', { level: 3, name: 'Platform Engineer' })).toHaveFocus();
    expect(screen.getByText('Job 1 of 2')).toBeInTheDocument();
  });

  it('walks the fresh list, not one cached before another job became ready', async () => {
    const user = userEvent.setup();
    // Seen earlier (e.g. by the Jobs strip): only one job was ready then.
    setQueryData(queryKey('guidedQueue', {}), {
      items: [
        {
          application: readyApp(IDS.app1, IDS.job1, 'Backend Engineer', 'Northwind Labs'),
          handoff: null,
          handoffBlockedReason: null,
          score: 80,
          autoEligible: false,
        },
      ],
      total: 1,
    });
    renderInShell(<ReviewQueueScreen />);
    await user.click(await screen.findByRole('button', { name: 'Apply to all ready (2)' }));
    expect(await screen.findByText('Job 1 of 2')).toBeInTheDocument();
  });

  it('says so when no job waits in guided mode', async () => {
    const user = userEvent.setup();
    backend.on('GET', '/v1/applications/guided', { items: [], total: 0 });
    const view = renderInShell(<ReviewQueueScreen />);
    await user.click(await screen.findByRole('button', { name: 'Apply to all ready (2)' }));
    expect(await screen.findByRole('heading', { name: 'Nothing is waiting for you' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Find jobs' }));
    expect(view.navigate).toHaveBeenCalledWith('find-jobs');
  });

  it('keeps the same key when "Done" is pressed again after a failure, and works offline only for reading', async () => {
    const user = userEvent.setup();
    const view = renderInShell(<ReviewQueueScreen />);
    backend.on('POST', `${APP}/manual-report`, () =>
      apiError(503, 'service_unavailable', 'Please try again shortly.'),
    );
    await user.click(await screen.findByRole('button', { name: 'Apply to all ready (2)' }));
    await screen.findByRole('heading', { level: 3, name: 'Backend Engineer' });

    await user.click(screen.getByRole('button', { name: 'Done, next job' }));
    expect(await screen.findByText('Please try again shortly.')).toBeInTheDocument();
    expect(screen.getByText('Job 1 of 2')).toBeInTheDocument();

    backend.on('POST', `${APP}/manual-report`, makeApplication({ status: 'submitted_manual' }));
    await user.click(screen.getByRole('button', { name: 'Done, next job' }));
    await screen.findByRole('heading', { level: 3, name: 'Platform Engineer' });
    const keys = backend
      .calls('POST', `${APP}/manual-report`)
      .map((call) => call.headers.get('Idempotency-Key'));
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);

    view.setOnline(false);
    expect(screen.getByRole('button', { name: 'Done, next job' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open application page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Copy answer to Seniority' })).toBeEnabled();
  });
});

describe('Application checklist', () => {
  it('shows the job, where you apply, the CV, your answers, the questions waiting and the extras', async () => {
    const user = await openDetail();

    expect(screen.getByText('Northwind Labs')).toBeInTheDocument();
    expect(await screen.findByText('jobs.northwind.example')).toBeInTheDocument();
    expect(screen.getByText('Quick apply')).toBeInTheDocument();
    expect(screen.getByText('Version 1')).toBeInTheDocument();
    expect(screen.getAllByText('asha-verma-cv.pdf').length).toBeGreaterThan(0);

    const answers = screen.getByRole('list', { name: 'Your answers' });
    expect(within(answers).getAllByRole('heading', { level: 4 })).toHaveLength(3);
    const waiting = screen.getByRole('list', { name: 'Questions waiting' });
    expect(within(waiting).getAllByRole('heading', { level: 4 })).toHaveLength(2);
    expect(screen.getByText('2 left')).toBeInTheDocument();

    const name = question('Full name');
    expect(within(name).getByText('Asha Verma')).toBeInTheDocument();
    expect(within(name).getByText('From your profile')).toBeInTheDocument();
    await user.click(within(name).getByText('Where we found it'));
    expect(within(name).getByRole('list', { name: 'Found in your CV: Full name' })).toHaveTextContent(
      'ASHA VERMA, Backend Engineer',
    );
    expect(within(name).getByText(/Your CV, page 1/)).toBeInTheDocument();

    const salary = question('Expected salary');
    expect(within(salary).getByText('It does not say gross or net, base or total.')).toBeInTheDocument();
    expect(within(salary).getByText('Your saved figure is gross base pay per month.')).toBeInTheDocument();
    // The unit is spelled out next to the input.
    expect(
      within(salary).getAllByText(/AED per month, gross, base pay, expected pay/).length,
    ).toBeGreaterThan(0);

    await user.click(screen.getByText('More options'));
    const checklist = screen.getByRole('region', { name: 'Before you apply' });
    expect(within(checklist).getByText(/\(done\)/)).toBeInTheDocument();
    expect(within(checklist).getByText(/\(to do\)/)).toBeInTheDocument();
    const auto = screen.getByRole('region', { name: 'Automatic sending' });
    expect(within(auto).getByText('Not available for this job. You can apply yourself.')).toBeInTheDocument();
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
    // The answered question moves to "Your answers", and the keyboard follows it.
    const answers = screen.getByRole('list', { name: 'Your answers' });
    expect(await within(answers).findByText('AED 20,000 per month')).toBeInTheDocument();
    expect(screen.getByText('1 left')).toBeInTheDocument();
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
    // Saving it for future applications means using it there; asking each time is the other choice.
    const when = within(salary).getByRole('combobox', { name: /When may we use it again/ });
    expect(when).toHaveValue('always');
    await user.click(within(salary).getByRole('button', { name: 'Save answer to Expected salary' }));

    await waitFor(() => expect(backend.calls('PUT', `${APP}/draft/answers/q_salary`)).toHaveLength(1));
    expect(backend.calls('PUT', `${APP}/draft/answers/q_salary`)[0]!.body).toEqual({
      value: 21000,
      saveForReuse: { reusePermission: 'always' },
    });

    await user.selectOptions(when, 'Ask me each time');
    await user.click(within(salary).getByRole('button', { name: 'Save answer to Expected salary' }));
    await waitFor(() => expect(backend.calls('PUT', `${APP}/draft/answers/q_salary`)).toHaveLength(2));
    expect(backend.calls('PUT', `${APP}/draft/answers/q_salary`)[1]!.body).toEqual({
      value: 21000,
      saveForReuse: { reusePermission: 'ask_each_time' },
    });
  });

  it('never offers reuse for a personal question and sends a yes/no answer chosen with the keyboard', async () => {
    const user = await openDetail();
    const path = `${APP}/draft/answers/q_auth`;
    backend.on('PUT', path, makeDetail());
    const auth = question('Are you legally authorised to work in the UAE?');

    expect(within(auth).getByText('Personal: Right to work')).toBeInTheDocument();
    expect(within(auth).queryByRole('checkbox', { name: /save this answer/i })).toBeNull();
    expect(within(auth).getByText(/We never save them/)).toBeInTheDocument();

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

  it('changes the CV by preparing the application again with that version', async () => {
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

    const change = screen.getByRole('button', { name: 'Change the CV' });
    expect(change).toHaveAttribute('aria-expanded', 'false');
    await user.click(change);
    const select = await screen.findByRole('combobox', { name: 'CV for this job' });
    expect(select).toHaveValue(IDS.cv1);
    await user.selectOptions(select, 'asha-verma-cv-v2.pdf (version 2)');
    await user.click(screen.getByRole('button', { name: 'Use this CV' }));

    await waitFor(() => expect(backend.calls('POST', `${APP}/draft`)).toHaveLength(1));
    expect(backend.calls('POST', `${APP}/draft`)[0]!.body).toEqual({ cvAssetId: IDS.cv2 });
    expect(await screen.findByText('Version 2')).toBeInTheDocument();
  });

  it('offers to get an application ready that has no draft yet', async () => {
    backend.on(
      'GET',
      APP,
      makeDetail({ status: 'shortlisted', bucket: null, draft: null, currentDraftId: null }),
    );
    backend.on('POST', `${APP}/draft`, makeDetail());
    const user = await openDetail();

    expect(screen.getByText('We have not prepared this application yet.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Your answers' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Get it ready' }));

    await waitFor(() => expect(backend.calls('POST', `${APP}/draft`)).toHaveLength(1));
    expect(backend.calls('POST', `${APP}/draft`)[0]!.body).toEqual({ cvAssetId: IDS.cv1 });
    expect(await screen.findByRole('list', { name: 'Your answers' })).toBeInTheDocument();
  });
});

describe('Application page and manual actions', () => {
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
    expect(screen.getByText('Unusual address: check it carefully')).toBeInTheDocument();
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
      'We expected jobs.northwind.example, but the link goes to apply.elsewhere.example.',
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
    expect(screen.getByText('Unusual address: check it carefully')).toBeInTheDocument();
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

  it('does not offer the application page of a closed job', async () => {
    backend.on('GET', APP, makeDetail({ job: makeJob({ status: 'expired' }) }));
    await openDetail();

    expect(screen.getByText('This job has closed. You cannot apply to it any more.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open application page' })).toBeNull();
    expect(screen.getByText('This job has closed, so its page is not opened.')).toBeInTheDocument();
  });

  it('marks it applied only after confirmation and retries with the same idempotency key', async () => {
    const user = await openDetail();
    const path = `${APP}/manual-report`;
    backend.on('POST', path, () => apiError(503, 'service_unavailable', 'Please try again shortly.'));

    await user.click(screen.getByRole('button', { name: MANUAL_REPORT_LABEL }));
    const dialog = await screen.findByRole('dialog', { name: 'Did you send this application?' });
    expect(backend.calls('POST', path)).toHaveLength(0);
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await user.click(within(dialog).getByRole('button', { name: 'Yes, I sent it' }));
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
    await user.click(within(dialog).getByRole('button', { name: 'Yes, I sent it' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const calls = backend.calls('POST', path);
    expect(calls).toHaveLength(2);
    const key = calls[0]!.headers.get('Idempotency-Key');
    expect(key).toMatch(/^[\w-]{16,128}$/);
    expect(calls[1]!.headers.get('Idempotency-Key')).toBe(key);
    expect(await screen.findByRole('heading', { name: 'Applied by you' })).toBeInTheDocument();
    expect(screen.getByText(/The employer has not confirmed it to us/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: MANUAL_REPORT_LABEL })).toBeNull();
  });

  it('drops the "come back and press I have applied" hint once it is marked applied', async () => {
    const user = await openDetail();
    backend.on('POST', `${APP}/handoff`, {
      url: 'https://jobs.northwind.example/postings/42/apply',
      hostname: 'jobs.northwind.example',
      idn: false,
      routeType: 'native',
      portal: null,
    });
    await screen.findByText('jobs.northwind.example');
    await user.click(screen.getByRole('button', { name: 'Open application page' }));
    expect(await screen.findByText('Opened jobs.northwind.example in a new tab')).toBeInTheDocument();

    backend.on(
      'POST',
      `${APP}/manual-report`,
      makeApplication({ status: 'submitted_manual', bucket: 'manually_reported' }),
    );
    backend.on(
      'GET',
      APP,
      makeDetail({
        status: 'submitted_manual',
        bucket: 'manually_reported',
        manualReportedAt: '2026-12-03T08:00:00.000Z',
      }),
    );
    await user.click(screen.getByRole('button', { name: MANUAL_REPORT_LABEL }));
    const dialog = await screen.findByRole('dialog', { name: 'Did you send this application?' });
    await user.click(within(dialog).getByRole('button', { name: 'Yes, I sent it' }));

    expect(await screen.findByRole('heading', { name: 'Applied by you' })).toBeInTheDocument();
    expect(screen.queryByText('Opened jobs.northwind.example in a new tab')).toBeNull();
    expect(screen.queryByText(/press “I have applied”/)).toBeNull();
  });

  it('skips and restores', async () => {
    const user = await openDetail();
    backend.on('POST', `${APP}/skip`, makeApplication({ status: 'skipped', bucket: null }));
    backend.on('GET', APP, makeDetail({ status: 'skipped', bucket: null }));

    await user.click(screen.getByText('More options'));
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

  it('settles an unclear outcome with one of the three choices', async () => {
    backend.on('GET', APP, makeDetail({ status: 'unknown_outcome' }));
    const user = await openDetail();
    const path = `${APP}/reconcile`;
    backend.on('POST', path, makeApplication({ status: 'draft_ready', bucket: 'ready' }));
    const panelName = 'Did your application arrive?';

    const panel = screen.getByRole('region', { name: panelName });
    expect(within(panel).getAllByRole('radio')).toHaveLength(3);
    // No manual page opening while an application may already have arrived.
    expect(screen.queryByRole('button', { name: 'Open application page' })).toBeNull();

    await user.click(within(panel).getByRole('button', { name: 'Save my answer' }));
    expect(within(panel).getByRole('alert')).toHaveTextContent('Choose one answer first.');
    expect(backend.calls('POST', path)).toHaveLength(0);

    await user.click(within(panel).getByRole('radio', { name: 'It did not arrive: get it ready again' }));
    backend.on('GET', APP, makeDetail({ status: 'draft_ready', bucket: 'ready' }));
    await user.click(within(panel).getByRole('button', { name: 'Save my answer' }));

    await waitFor(() => expect(backend.calls('POST', path)).toHaveLength(1));
    expect(backend.calls('POST', path)[0]!.body).toEqual({ resolution: 'not_received_retry' });
    await waitFor(() => expect(screen.queryByRole('region', { name: panelName })).toBeNull());
  });

  it('opens the profile details from the keyboard, copies a field and downloads the CV', async () => {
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
    await user.click(screen.getByText('More options'));
    expect(backend.calls('GET', '/v1/profile/kit')).toHaveLength(0);

    const toggle = screen.getByRole('button', { name: 'Show my profile details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    const kit = await screen.findByRole('group', { name: 'Show my profile details' });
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
    requestQueueFocus(IDS.app1);
    const view = renderInShell(<ReviewQueueScreen />);
    await screen.findByRole('heading', { level: 2, name: 'Backend Engineer' });
    await user.click(screen.getByRole('button', { name: 'Change the CV' }));
    await screen.findByRole('combobox', { name: 'CV for this job' });

    view.setOnline(false);

    expect(screen.getByRole('heading', { level: 2, name: 'Backend Engineer' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open application page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: MANUAL_REPORT_LABEL })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Skip this job' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Get it ready again' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'CV for this job' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save answer to Expected salary' })).toBeDisabled();
    // Copying needs no network.
    expect(screen.getByRole('button', { name: 'Copy answer to Full name' })).toBeEnabled();
  });
});

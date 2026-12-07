// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Application } from '@jaa/contracts';
import { apiError, json } from '../../../test/fake-api';
import { clearQueryCache } from '../../state/query';
import { peekQueueFocus, takeQueueFocus } from '../find-jobs/queue-handoff';
import {
  createBackend,
  IDS,
  makeAppEvent,
  makeApplication,
  makeJob,
  makeMe,
  makeReceipt,
  page,
  renderInShell,
  signIn,
  type Backend,
} from '../review-queue/testing/harness';
import { filterFromValue, HistoryScreen } from '.';

let backend: Backend;

const confirmed = (): Application =>
  makeApplication({
    status: 'submitted',
    bucket: 'confirmed_submitted',
    mode: 'auto',
    submittedAt: '2026-12-02T10:00:00.000Z',
  });
const manual = (): Application =>
  makeApplication({
    id: IDS.app2,
    jobId: IDS.job2,
    job: makeJob({ id: IDS.job2, title: 'Platform Engineer', company: 'Fabrikam' }),
    status: 'submitted_manual',
    bucket: 'manually_reported',
    manualReportedAt: '2026-12-03T08:00:00.000Z',
  });
const skipped = (): Application =>
  makeApplication({
    id: IDS.app3,
    jobId: IDS.job3,
    job: makeJob({ id: IDS.job3, title: 'Data Engineer', company: 'Tailspin' }),
    status: 'skipped',
    bucket: null,
  });

beforeEach(async () => {
  await signIn();
  backend = createBackend();
  backend.on('GET', '/v1/applications', page([confirmed(), manual(), skipped()]));
});
afterEach(() => {
  clearQueryCache();
  takeQueueFocus();
});

const item = (title: string): HTMLElement => {
  const element = screen.getByRole('heading', { level: 3, name: title }).closest('li');
  if (element === null) throw new Error(`No history item for ${title}`);
  return element;
};

describe('History screen', () => {
  it('shows a loading state, then every application with exactly one current status', async () => {
    renderInShell(<HistoryScreen />, { screen: 'history' });

    expect(screen.getByRole('status', { busy: true })).toHaveTextContent('Loading your applications');
    const list = await screen.findByRole('list', { name: 'Applications' });
    expect(within(list).getAllByRole('heading', { level: 3 })).toHaveLength(3);

    for (const [title, status] of [
      ['Backend Engineer', 'Sent (confirmed by employer)'],
      ['Platform Engineer', 'Applied by you'],
      ['Data Engineer', 'Skipped'],
    ] as const) {
      const badges = item(title).querySelectorAll('.jaa-badge');
      const statusBadges = [...badges].filter((badge) =>
        badge.closest('p')?.textContent?.startsWith('Status:'),
      );
      expect(statusBadges).toHaveLength(1);
      expect(statusBadges[0]).toHaveTextContent(status);
    }
    expect(backend.calls('GET', '/v1/applications')[0]!.url.searchParams.get('bucket')).toBeNull();
  });

  it('keeps a confirmed submission and a manual report apart in words and in appearance', async () => {
    renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });

    const sent = item('Backend Engineer');
    const reported = item('Platform Engineer');

    expect(sent).toHaveTextContent('The employer confirmed it');
    expect(sent).toHaveTextContent('A receipt is saved.');
    expect(sent).not.toHaveTextContent('Applied by you');
    expect(reported).toHaveTextContent('Applied by you');
    expect(reported).toHaveTextContent('You applied yourself');
    expect(reported).toHaveTextContent('Not confirmed by the employer.');
    expect(reported).not.toHaveTextContent('Sent (confirmed by employer)');

    expect(sent).toHaveClass('jaa-hist-item--confirmed');
    expect(sent).not.toHaveClass('jaa-hist-item--manual');
    expect(reported).toHaveClass('jaa-hist-item--manual');
    expect(reported).not.toHaveClass('jaa-hist-item--confirmed');
    // Different badge tone and glyph as well, so the difference does not rest on one cue.
    expect(sent.querySelectorAll('.jaa-badge--success')).toHaveLength(1);
    expect(sent.querySelector('.jaa-badge--success')).toHaveTextContent('Sent (confirmed by employer)');
    expect(reported.querySelector('.jaa-badge--success')).toBeNull();

    expect(
      within(sent).getByRole('button', { name: 'Receipt and what happened: Backend Engineer' }),
    ).toBeInTheDocument();
    expect(
      within(reported).getByRole('button', { name: 'What happened: Platform Engineer' }),
    ).toBeInTheDocument();
    expect(item('Data Engineer')).not.toHaveClass('jaa-hist-item--confirmed', 'jaa-hist-item--manual');
  });

  it('filters by bucket through the list route', async () => {
    const user = userEvent.setup();
    renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });
    backend.on('GET', '/v1/applications', (request) =>
      json(200, page(request.url.searchParams.get('bucket') === 'confirmed_submitted' ? [confirmed()] : [])),
    );

    const filter = screen.getByRole('group', { name: 'Show' });
    expect(
      within(filter)
        .getAllByRole('button')
        .map((chip) => chip.textContent),
    ).toEqual(['Everything', 'Applied by you', 'Sent (confirmed by employer)', 'Skipped', 'Could not send']);
    expect(within(filter).getByRole('button', { name: 'Everything' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(within(filter).getByRole('button', { name: 'Sent (confirmed by employer)' }));
    expect(within(filter).getByRole('button', { name: 'Sent (confirmed by employer)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await waitFor(() => expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(1));
    expect(
      backend
        .calls('GET', '/v1/applications')
        .some((call) => call.url.searchParams.get('bucket') === 'confirmed_submitted'),
    ).toBe(true);

    await user.click(within(filter).getByRole('button', { name: 'Skipped' }));
    expect(await screen.findByRole('heading', { name: 'Nothing here' })).toBeInTheDocument();
    expect(
      backend
        .calls('GET', '/v1/applications')
        .some((call) => call.url.searchParams.get('status') === 'skipped'),
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Show everything' }));
    expect(within(filter).getByRole('button', { name: 'Everything' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('maps filter values to list queries', () => {
    expect(filterFromValue('all')).toEqual({});
    expect(filterFromValue('bucket:manually_reported')).toEqual({ bucket: 'manually_reported' });
    expect(filterFromValue('status:failed_final')).toEqual({ status: 'failed_final' });
    expect(filterFromValue('bucket:nonsense')).toEqual({});
  });

  it('opens the receipt and the event timeline of one application from the keyboard', async () => {
    const user = userEvent.setup();
    const events = `/v1/applications/${IDS.app1}/events`;
    backend.on('GET', events, {
      items: [
        makeAppEvent(1, { type: 'draft_prepared', toStatus: 'draft_ready' }),
        makeAppEvent(2, { type: 'attempt_accepted', fromStatus: 'submitting', toStatus: 'submitted' }),
        makeAppEvent(3, { type: 'receipt_stored' }),
      ],
      nextAfter: 3,
    });
    backend.on('GET', `/v1/applications/${IDS.app1}/receipt`, makeReceipt({ reconciled: true }));
    backend.on('GET', '/v1/policy', {
      env: 'test',
      submissionsEnabled: true,
      killSwitch: { global: false, providers: [] },
      providers: [{ id: 'greenhouse', displayName: 'Greenhouse', tenants: [] }],
    });
    renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });
    expect(backend.calls('GET', events)).toHaveLength(0);

    const toggle = screen.getByRole('button', { name: 'Receipt and what happened: Backend Engineer' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    toggle.focus();
    await user.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    const timeline = await screen.findByRole('list', { name: 'Timeline, oldest first' });
    expect(
      within(timeline)
        .getAllByRole('listitem')
        .map((entry) => entry.firstChild?.textContent),
    ).toEqual(['Application prepared', 'Accepted by the employer', 'Receipt saved']);
    expect(within(timeline).getByText('Sending → Sent (confirmed by employer)')).toBeInTheDocument();
    expect(backend.calls('GET', events)[0]!.url.searchParams.get('after')).toBe('0');

    const receipt = await screen.findByLabelText('Receipt details');
    expect(receipt).toHaveTextContent('RCPT-2026-000123');
    expect(receipt).toHaveTextContent('We checked again later');
    expect(receipt).toHaveTextContent('northwind');
    expect(await within(receipt).findByText('Greenhouse')).toBeInTheDocument();

    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list', { name: 'Timeline, oldest first' })).toBeNull();
  });

  it('shows the server message when a timeline cannot be loaded', async () => {
    const user = userEvent.setup();
    backend.on('GET', `/v1/applications/${IDS.app2}/events`, () =>
      apiError(404, 'not_found', 'This application no longer exists.'),
    );
    renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });

    await user.click(screen.getByRole('button', { name: 'What happened: Platform Engineer' }));

    expect(await within(item('Platform Engineer')).findByRole('alert')).toHaveTextContent(
      'This application no longer exists.',
    );
    // A manual report has no receipt to ask for.
    expect(backend.calls('GET', /\/receipt$/)).toHaveLength(0);
  });

  it('pages with the cursor', async () => {
    const user = userEvent.setup();
    backend.on('GET', '/v1/applications', (request) =>
      request.url.searchParams.get('cursor') === 'cGFnZTI'
        ? json(200, page([skipped()]))
        : json(200, page([confirmed(), manual()], 'cGFnZTI')),
    );
    renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Show more' }));

    await waitFor(() => expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(3));
    const calls = backend.calls('GET', '/v1/applications');
    expect(calls.at(-1)!.url.searchParams.get('cursor')).toBe('cGFnZTI');
    expect(calls.at(-1)!.url.searchParams.get('limit')).toBe('25');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(screen.getByText('That is everything.')).toBeInTheDocument();
  });

  it('shows the empty and the error state', async () => {
    const user = userEvent.setup();
    backend.on('GET', '/v1/applications', page([]));
    const first = renderInShell(<HistoryScreen />, { screen: 'history' });
    expect(await screen.findByRole('heading', { name: 'No applications yet' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Find jobs' }));
    expect(first.navigate).toHaveBeenCalledWith('find-jobs');
    first.unmount();
    clearQueryCache();

    backend.on('GET', '/v1/applications', () => apiError(500, 'internal_error', 'History is unavailable.'));
    renderInShell(<HistoryScreen />, { screen: 'history' });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('History is unavailable.');
    backend.on('GET', '/v1/applications', page([confirmed()]));
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list', { name: 'Applications' })).toBeInTheDocument();
  });

  it('restores a skipped job, and not while offline', async () => {
    const user = userEvent.setup();
    const path = `/v1/applications/${IDS.app3}/restore`;
    backend.on('POST', path, makeApplication({ id: IDS.app3, status: 'shortlisted', bucket: null }));
    const view = renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });

    view.setOnline(false);
    expect(screen.getByRole('button', { name: 'Restore: Data Engineer' })).toBeDisabled();
    // Reading stays possible offline.
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(3);
    view.setOnline(true);

    backend.on('GET', '/v1/applications', page([confirmed(), manual()]));
    await user.click(screen.getByRole('button', { name: 'Restore: Data Engineer' }));

    await waitFor(() => expect(backend.calls('POST', path)).toHaveLength(1));
    await waitFor(() => expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(2));
  });

  it('shows the refusal of a restore with the server message', async () => {
    const user = userEvent.setup();
    backend.on('POST', `/v1/applications/${IDS.app3}/restore`, () =>
      apiError(409, 'invalid_transition', 'This job can no longer be restored.'),
    );
    renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });

    await user.click(screen.getByRole('button', { name: 'Restore: Data Engineer' }));
    expect(await screen.findByText('This job can no longer be restored.')).toBeInTheDocument();
  });

  it('hands an unfinished application over to the to-do list', async () => {
    const user = userEvent.setup();
    backend.on('GET', '/v1/applications', page([makeApplication(), confirmed()].slice(0, 1)));
    const view = renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });

    await user.click(screen.getByRole('button', { name: 'Continue: Backend Engineer' }));

    expect(peekQueueFocus()).toBe(IDS.app1);
    expect(view.navigate).toHaveBeenCalledWith('review-queue');
  });

  it('does not offer Continue for finished applications or before onboarding is complete', async () => {
    backend.on('GET', '/v1/applications', page([makeApplication(), confirmed(), manual()]));
    const me = makeMe();
    me.onboarding = { ...me.onboarding, questionnaireComplete: false, complete: false };
    renderInShell(<HistoryScreen />, { screen: 'history', me });
    await screen.findByRole('list', { name: 'Applications' });

    expect(screen.queryByRole('button', { name: /^Continue/ })).toBeNull();
  });

  it('records what happened next with one tap, with an optional short note', async () => {
    const user = userEvent.setup();
    const path = `/v1/applications/${IDS.app2}/outcome`;
    const saved = { ...manual(), outcome: 'interview', outcomeAt: '2026-12-06T09:00:00.000Z' } as const;
    backend.on('PUT', path, (request) =>
      json(200, {
        ...saved,
        outcomeNote: (request.body as { note?: string | null }).note ?? null,
      }),
    );
    renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });

    // Only sent or applied ones can have an outcome.
    expect(within(item('Data Engineer')).queryByRole('group', { name: 'What happened next?' })).toBeNull();
    const group = within(item('Platform Engineer')).getByRole('group', { name: 'What happened next?' });
    expect(within(group).getAllByRole('button')).toHaveLength(6);

    backend.on('GET', '/v1/applications', page([confirmed(), saved, skipped()]));
    await user.click(within(group).getByRole('button', { name: 'Interview: Platform Engineer' }));
    await waitFor(() => expect(backend.calls('PUT', path)).toHaveLength(1));
    expect(backend.calls('PUT', path)[0]!.body).toEqual({ outcome: 'interview' });
    await waitFor(() =>
      expect(
        within(item('Platform Engineer')).getByRole('button', { name: 'Interview: Platform Engineer' }),
      ).toHaveAttribute('aria-pressed', 'true'),
    );
    expect(item('Platform Engineer')).toHaveTextContent('What happened: Interview');

    await user.click(screen.getByRole('button', { name: 'Add a note: Platform Engineer' }));
    const note = screen.getByRole('textbox', { name: 'Your note' });
    await user.type(note, 'x'.repeat(501));
    expect(screen.getByText('Make it shorter: 501 of 500 letters.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled();
    await user.clear(note);
    await user.type(note, 'Second round on Monday');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(backend.calls('PUT', path)).toHaveLength(2));
    expect(backend.calls('PUT', path)[1]!.body).toEqual({
      outcome: 'interview',
      note: 'Second round on Monday',
    });
  });

  it('shows a refused outcome with the server message', async () => {
    const user = userEvent.setup();
    backend.on('PUT', `/v1/applications/${IDS.app1}/outcome`, () =>
      apiError(409, 'invalid_transition', 'This application was not sent yet.'),
    );
    renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });
    await user.click(screen.getByRole('button', { name: 'Offer: Backend Engineer' }));
    expect(await screen.findByText(/This application was not sent yet\./)).toBeInTheDocument();
  });

  it('calls a job the Auto apply switch saved "Preparing"', async () => {
    backend.on('GET', '/v1/auto-apply', {
      enabled: true,
      enabledAt: '2026-11-30T00:00:00.000Z',
      consentReceiptId: null,
      consent: null,
      run: null,
      submissionsEnabled: false,
    });
    const saved = makeApplication({ status: 'shortlisted', bucket: null, currentDraftId: null });
    backend.on('GET', '/v1/applications', page([saved]));
    renderInShell(<HistoryScreen />, { screen: 'history' });
    await screen.findByRole('list', { name: 'Applications' });
    await waitFor(() => expect(item('Backend Engineer')).toHaveTextContent('Preparing'));
  });
});

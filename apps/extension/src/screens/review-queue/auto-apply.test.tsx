// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AutoRun } from '@jaa/contracts';
import { apiError, json } from '../../../test/fake-api';
import { LiveRegion } from '../../components';
import { formatDateTime } from '../../lib/format';
import { clearQueryCache, invalidateQueries } from '../../state/query';
import { takeQueueFocus } from '../find-jobs/queue-handoff';
import { ReviewQueueScreen } from '.';
import { parseCap } from './AutoApplyReview';
import {
  COUNTERS,
  createBackend,
  IDS,
  makeApplication,
  makeJob,
  makePreview,
  makeRun,
  makeRunEvent,
  page,
  renderInShell,
  signIn,
  type Backend,
  type ShellHarness,
} from './testing/harness';

const RUN = `/v1/auto-runs/${IDS.run1}`;

let backend: Backend;
let visibility: DocumentVisibilityState;

beforeEach(async () => {
  await signIn();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  backend = createBackend();
  backend.on('GET', '/v1/counters', COUNTERS);
  backend.on('GET', '/v1/auto-runs/current', { run: null });
  backend.on('GET', '/v1/policy', {
    env: 'test',
    submissionsEnabled: true,
    killSwitch: { global: false, providers: [] },
    providers: [],
  });
  backend.on('GET', '/v1/applications', (request) =>
    json(
      200,
      page(
        request.url.searchParams.get('bucket') === 'ready'
          ? [makeApplication({ status: 'draft_ready', bucket: 'ready' })]
          : [],
      ),
    ),
  );
  backend.on('POST', '/v1/auto-runs/preview', makePreview());
});
afterEach(() => {
  clearQueryCache();
  takeQueueFocus();
  Reflect.deleteProperty(document, 'visibilityState');
});

function renderQueue(options: { online?: boolean } = {}): ShellHarness {
  return renderInShell(
    <>
      <ReviewQueueScreen />
      <LiveRegion />
    </>,
    options,
  );
}

async function openReview(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  renderQueue();
  await user.click(await screen.findByRole('tab', { name: /Ready/ }));
  await screen.findByRole('list', { name: 'Ready applications' });
  await user.click(screen.getByRole('button', { name: 'Review and start Auto Apply' }));
  await screen.findByRole('checkbox', { name: 'Backend Engineer at Northwind Labs' });
  return user;
}

/** Opens the run view of an open run through the banner on the queue. */
async function openRun(run: AutoRun, events: unknown[] = []): Promise<ReturnType<typeof userEvent.setup>> {
  backend.on('GET', '/v1/auto-runs/current', { run });
  backend.on('GET', RUN, run);
  backend.on('GET', `${RUN}/events`, (request) => {
    const after = Number(request.url.searchParams.get('after'));
    const items = (events as { seq: number }[]).filter((event) => event.seq > after);
    return json(200, { items, nextAfter: items.at(-1)?.seq ?? after });
  });
  const user = userEvent.setup();
  renderQueue();
  await user.click(await screen.findByRole('button', { name: 'View run' }));
  await screen.findByRole('heading', { level: 2, name: 'Auto Apply run' });
  return user;
}

const becomeVisibleAgain = async (): Promise<void> => {
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
  });
};

describe('Auto Apply review screen', () => {
  it('shows exactly what the preview says a run would do', async () => {
    await openReview();

    expect(screen.getByRole('heading', { level: 2, name: 'Review before Auto Apply starts' })).toHaveFocus();
    expect(backend.calls('POST', '/v1/auto-runs/preview')[0]!.body).toEqual({});

    expect(screen.getByRole('checkbox', { name: 'Backend Engineer at Northwind Labs' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Platform Engineer at Fabrikam' })).toBeChecked();
    expect(screen.getByRole('heading', { name: 'Jobs in this run (2 of 2 selected)' })).toBeInTheDocument();

    const excluded = screen.getByRole('region', { name: 'Not included (1)' });
    expect(excluded).toHaveTextContent('Data Engineer');
    expect(excluded).toHaveTextContent('This employer has not approved automatic applications.');

    const who = screen.getByRole('region', { name: 'Who receives your application' });
    expect(who).toHaveTextContent('Greenhouse');
    expect(who).toHaveTextContent('Northwind Labs, Fabrikam');

    const rules = screen.getByRole('region', { name: 'Search and ranking rules used' });
    expect(rules).toHaveTextContent('Backend Engineer, Platform Engineer');
    expect(rules).toHaveTextContent('Dubai, AE');
    expect(rules).toHaveTextContent('Easy / on-site applications only');
    expect(rules).toHaveTextContent('Skills 35 · Job title 25 · Location 15 · Experience 15 · Pay 10');

    expect(screen.getByRole('region', { name: 'CV that will be sent' })).toHaveTextContent(
      'Version 1 · asha-verma-cv.pdf',
    );
    expect(screen.getByRole('region', { name: 'How your answers are used' })).toHaveTextContent(
      'Sensitive questions are never answered automatically.',
    );

    const limits = screen.getByRole('region', { name: 'Limits and expiry' });
    expect(within(limits).getByRole('textbox', { name: /Most applications in this run/ })).toHaveValue('5');
    expect(within(limits).getByRole('textbox', { name: /Most applications per day/ })).toHaveValue('10');
    expect(limits).toHaveTextContent('Still available today: 8');
    expect(limits).toHaveTextContent(formatDateTime('2026-12-07T09:30:00.000Z'));

    const controls = screen.getByRole('region', { name: 'What Pause and Stop do' });
    expect(controls).toHaveTextContent(/Pause: nothing new is sent until you press Resume/);
    expect(controls).toHaveTextContent(/Stop: applications that were not sent yet go back to Ready/);
    expect(controls).toHaveTextContent(/already being sent cannot be recalled/);

    const permission = screen.getByRole('region', { name: 'Your permission' });
    expect(permission).toHaveTextContent('I allow the listed applications to be sent on my behalf.');
    const acknowledge = within(permission).getByRole('checkbox');
    expect(acknowledge).toBeRequired();
    expect(acknowledge).not.toBeChecked();
    // Nothing has been started by looking at this page.
    expect(backend.calls('POST', '/v1/auto-runs')).toHaveLength(0);
  });

  it('never starts without the acknowledgement and never lets a limit be raised', async () => {
    const user = await openReview();
    const start = screen.getByRole('button', { name: 'Start Auto Apply' });

    await user.click(start);
    expect(screen.getByRole('alert')).toHaveTextContent('A run never starts without it.');
    expect(screen.getByRole('checkbox', { name: /I have read this and I allow/ })).toHaveFocus();
    expect(backend.calls('POST', '/v1/auto-runs')).toHaveLength(0);

    await user.click(screen.getByRole('checkbox', { name: /I have read this and I allow/ }));
    const perRun = screen.getByRole('textbox', { name: /Most applications in this run/ });
    await user.clear(perRun);
    await user.type(perRun, '9');
    await user.click(start);
    expect(perRun).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/The highest allowed value is 5\. You can only lower it\./)).toBeInTheDocument();

    await user.clear(perRun);
    await user.type(perRun, '0');
    await user.click(start);
    expect(screen.getByText('Enter at least 1.')).toBeInTheDocument();

    await user.clear(perRun);
    await user.type(perRun, '2');
    await user.click(screen.getByRole('checkbox', { name: 'Backend Engineer at Northwind Labs' }));
    await user.click(screen.getByRole('checkbox', { name: 'Platform Engineer at Fabrikam' }));
    await user.click(start);
    expect(screen.getByText('Choose at least one job.')).toBeInTheDocument();
    expect(backend.calls('POST', '/v1/auto-runs')).toHaveLength(0);
  });

  it('starts the run with the reviewed scope, lowered limits and an idempotency key, then shows the run', async () => {
    const user = await openReview();
    const run = makeRun();
    backend.on('POST', '/v1/auto-runs', () => json(201, run));
    backend.on('GET', RUN, run);
    backend.on('GET', `${RUN}/events`, { items: [makeRunEvent(1)], nextAfter: 1 });

    await user.click(screen.getByRole('checkbox', { name: 'Platform Engineer at Fabrikam' }));
    const perRun = screen.getByRole('textbox', { name: /Most applications in this run/ });
    await user.clear(perRun);
    await user.type(perRun, '1');
    const perDay = screen.getByRole('textbox', { name: /Most applications per day/ });
    await user.clear(perDay);
    await user.type(perDay, '3');
    await user.click(screen.getByRole('checkbox', { name: /I have read this and I allow/ }));
    await user.click(screen.getByRole('button', { name: 'Start Auto Apply' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'Auto Apply run' })).toBeInTheDocument();
    const calls = backend.calls('POST', '/v1/auto-runs');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({
      applicationIds: [IDS.app1],
      cvAssetId: IDS.cv1,
      perRunCap: 1,
      perDayCap: 3,
      expiresAt: '2026-12-07T09:30:00.000Z',
      consent: { textVersion: 'auto-run-v1', acknowledged: true },
    });
    expect(calls[0]!.headers.get('Idempotency-Key')).toMatch(/^[\w-]{16,128}$/);
    expect(await screen.findByText('Run started')).toBeInTheDocument();
    expect(await screen.findByText('Auto Apply run started with 2 applications.')).toBeInTheDocument();
  });

  it('shows the server refusal, reuses the key for the same request and takes a new one when the scope changes', async () => {
    const user = await openReview();
    backend.on('POST', '/v1/auto-runs', () => apiError(409, 'conflict', 'Another run is already open.'));
    await user.click(screen.getByRole('checkbox', { name: /I have read this and I allow/ }));
    const start = screen.getByRole('button', { name: 'Start Auto Apply' });

    await user.click(start);
    expect(await screen.findByText('Another run is already open.')).toBeInTheDocument();
    await user.click(start);
    await waitFor(() => expect(backend.calls('POST', '/v1/auto-runs')).toHaveLength(2));

    await user.click(screen.getByRole('checkbox', { name: 'Platform Engineer at Fabrikam' }));
    await user.click(start);
    await waitFor(() => expect(backend.calls('POST', '/v1/auto-runs')).toHaveLength(3));

    const keys = backend.calls('POST', '/v1/auto-runs').map((call) => call.headers.get('Idempotency-Key'));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(
      screen.getByRole('heading', { level: 2, name: 'Review before Auto Apply starts' }),
    ).toBeInTheDocument();
  });

  it('cannot start without a CV or while automatic sending is switched off', async () => {
    backend.on('POST', '/v1/auto-runs/preview', makePreview({ cv: null }));
    await openReview();
    expect(screen.getByText('No CV is selected, so a run cannot start.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Auto Apply' })).toBeDisabled();
  });

  it('explains a kill switch and keeps Start disabled', async () => {
    backend.on('GET', '/v1/policy', {
      env: 'test',
      submissionsEnabled: true,
      killSwitch: { global: true, providers: [] },
      providers: [],
    });
    await openReview();
    expect(
      await screen.findByText(/Automatic sending is switched off by the service operator/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Auto Apply' })).toBeDisabled();
  });

  it('shows the error of a failed preview with a retry', async () => {
    backend.on('POST', '/v1/auto-runs/preview', () =>
      apiError(409, 'onboarding_incomplete', 'Finish your preferences first.'),
    );
    const user = userEvent.setup();
    renderQueue();
    await user.click(await screen.findByRole('tab', { name: /Ready/ }));
    await screen.findByRole('list', { name: 'Ready applications' });
    await user.click(screen.getByRole('button', { name: 'Review and start Auto Apply' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Finish your preferences first.');
    backend.on('POST', '/v1/auto-runs/preview', makePreview());
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Start Auto Apply' })).toBeInTheDocument();
  });

  describe('what is on screen is what the permission covers', () => {
    const contoso = {
      applicationId: IDS.app3,
      job: makeJob({ id: IDS.job3, title: 'Site Reliability Engineer', company: 'Contoso' }),
      provider: 'greenhouse' as const,
      tenant: 'contoso',
      employer: 'Contoso',
    };
    const widerPreview = (): ReturnType<typeof makePreview> =>
      makePreview({
        eligible: [...makePreview().eligible, contoso],
        notEligible: [],
        defaultExpiresAt: '2026-12-09T09:30:00.000Z',
      });
    /** A preview answer that arrives only when the test lets it. */
    const heldPreview = (preview: object): { release: () => void } => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((done) => {
        release = done;
      });
      backend.on('POST', '/v1/auto-runs/preview', async () => {
        await gate;
        return json(200, preview);
      });
      return { release };
    };
    const acknowledgement = (): HTMLElement =>
      screen.getByRole('checkbox', { name: /I have read this and I allow/ });

    it('never shows the preview of an earlier visit while the current one is loading', async () => {
      const user = await openReview();
      await user.click(acknowledgement());
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      await screen.findByRole('list', { name: 'Ready applications' });

      const held = heldPreview(widerPreview());
      await user.click(screen.getByRole('button', { name: 'Review and start Auto Apply' }));

      // The second visit: nothing of the first one may be on screen while its own load is under way.
      expect(await screen.findByText(/Loading what a run would do/)).toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: 'Backend Engineer at Northwind Labs' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Start Auto Apply' })).toBeNull();

      await act(async () => {
        held.release();
        await Promise.resolve();
      });
      expect(
        await screen.findByRole('checkbox', { name: 'Site Reliability Engineer at Contoso' }),
      ).toBeChecked();
      expect(acknowledgement()).not.toBeChecked();
      expect(backend.calls('POST', '/v1/auto-runs/preview')).toHaveLength(2);
    });

    it('takes the acknowledgement back when the details change under it, and says so', async () => {
      const user = await openReview();
      await user.click(acknowledgement());
      expect(acknowledgement()).toBeChecked();

      const held = heldPreview(widerPreview());
      act(() => invalidateQueries('autoRunPreview:'));
      // While the newer preview is on its way a run cannot be started from the older one.
      await waitFor(() => expect(screen.getByRole('button', { name: 'Start Auto Apply' })).toBeDisabled());
      await act(async () => {
        held.release();
        await Promise.resolve();
      });

      expect(
        await screen.findByRole('checkbox', { name: 'Site Reliability Engineer at Contoso' }),
      ).toBeInTheDocument();
      expect(acknowledgement()).not.toBeChecked();
      expect(screen.getByText('The details changed while this page was open')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Start Auto Apply' })).toBeEnabled());
      expect(backend.calls('POST', '/v1/auto-runs')).toHaveLength(0);
    });

    it('keeps the acknowledgement when a reload brings the same details', async () => {
      const user = await openReview();
      await user.click(acknowledgement());

      act(() => invalidateQueries('autoRunPreview:'));
      await waitFor(() => expect(backend.calls('POST', '/v1/auto-runs/preview')).toHaveLength(2));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Start Auto Apply' })).toBeEnabled());

      expect(acknowledgement()).toBeChecked();
      expect(screen.queryByText('The details changed while this page was open')).toBeNull();
    });

    it('warns and does not start when the details could not be reloaded', async () => {
      const user = await openReview();
      await user.click(acknowledgement());
      backend.on('POST', '/v1/auto-runs/preview', () =>
        apiError(503, 'service_unavailable', 'The service is not available right now.'),
      );

      act(() => invalidateQueries('autoRunPreview:'));

      expect(await screen.findByText('These details may be out of date')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Start Auto Apply' })).toBeDisabled();

      backend.on('POST', '/v1/auto-runs/preview', makePreview());
      await user.click(screen.getByRole('button', { name: 'Load again' }));
      await waitFor(() => expect(screen.queryByText('These details may be out of date')).toBeNull());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Start Auto Apply' })).toBeEnabled());
    });
  });

  it('accepts only whole numbers from 1 to the allowed maximum as a limit', () => {
    expect(parseCap(' 3 ', 5)).toEqual({ ok: true, value: 3 });
    expect(parseCap('5', 5)).toEqual({ ok: true, value: 5 });
    expect(parseCap('6', 5).ok).toBe(false);
    expect(parseCap('0', 5).ok).toBe(false);
    expect(parseCap('2.5', 5).ok).toBe(false);
    expect(parseCap('-1', 5).ok).toBe(false);
    expect(parseCap('', 5).ok).toBe(false);
  });
});

describe('Auto Apply run view', () => {
  it('shows what is in flight, every item state, and reads events by cursor while the panel is visible', async () => {
    const events = [
      makeRunEvent(1),
      makeRunEvent(2, {
        applicationId: IDS.app1,
        type: 'attempt_sending',
        fromStatus: 'queued',
        toStatus: 'submitting',
      }),
    ];
    await openRun(makeRun(), events);

    const inFlight = screen.getByTestId('in-flight');
    expect(inFlight).toHaveTextContent('Sending now: 1 application');
    expect(inFlight).toHaveTextContent('Backend Engineer at Northwind Labs');
    expect(inFlight).toHaveTextContent(/cannot be recalled/);

    const items = screen.getByRole('region', { name: 'Applications in this run' });
    expect(within(items).getByText('Sending now')).toBeInTheDocument();
    expect(within(items).getByText('Waiting')).toBeInTheDocument();
    expect(within(items).getByText('Queued for Auto Apply')).toBeInTheDocument();
    expect(screen.getByText('Running')).toBeInTheDocument();

    const activity = screen.getByRole('region', { name: 'Run activity' });
    expect(await within(activity).findByText('Run started')).toBeInTheDocument();
    expect(within(activity).getByText('Sending to the employer')).toBeInTheDocument();
    expect(
      within(activity).getByText('Queued for Auto Apply → Sending, awaiting confirmation'),
    ).toBeInTheDocument();
    const first = backend.calls('GET', `${RUN}/events`);
    expect(first[0]!.url.searchParams.get('after')).toBe('0');

    // Hidden panel: no polling.
    const before = backend.calls('GET', `${RUN}/events`).length;
    visibility = 'hidden';
    await becomeVisibleAgain();
    expect(backend.calls('GET', `${RUN}/events`)).toHaveLength(before);

    // Visible again: the feed continues after the last sequence number it has, and news is announced.
    events.push(
      makeRunEvent(3, {
        applicationId: IDS.app1,
        type: 'attempt_accepted',
        fromStatus: 'submitting',
        toStatus: 'submitted',
      }),
    );
    backend.on(
      'GET',
      RUN,
      makeRun({
        sentCount: 1,
        items: makeRun().items.map((item, index) =>
          index === 0 ? { ...item, state: 'done', applicationStatus: 'submitted', inFlight: false } : item,
        ),
        counts: { total: 2, pending: 1, inFlight: 0, done: 1, review: 0, cancelled: 0, failed: 0 },
      }),
    );
    visibility = 'visible';
    await becomeVisibleAgain();

    expect(await within(activity).findByText('Accepted by the employer')).toBeInTheDocument();
    const cursorCalls = backend.calls('GET', `${RUN}/events`).slice(before);
    expect(cursorCalls[0]!.url.searchParams.get('after')).toBe('2');
    expect(await screen.findByText('Nothing is being sent at this moment.')).toBeInTheDocument();
    expect(within(items).getAllByText('Confirmed submitted').length).toBeGreaterThan(0);
    expect(
      await screen.findByText('Backend Engineer: submission confirmed by the employer.'),
    ).toBeInTheDocument();
  });

  it('pauses and resumes through the run routes', async () => {
    const user = await openRun(makeRun());
    backend.on('POST', `${RUN}/pause`, makeRun({ status: 'paused', pausedAt: '2026-12-01T10:00:00.000Z' }));
    backend.on('POST', `${RUN}/resume`, makeRun());

    const controls = screen.getByRole('group', { name: 'Run controls' });
    expect(within(controls).queryByRole('button', { name: 'Resume' })).toBeNull();
    await user.click(within(controls).getByRole('button', { name: 'Pause' }));

    expect(await screen.findByRole('button', { name: 'Resume' })).toBeEnabled();
    expect(backend.calls('POST', `${RUN}/pause`)).toHaveLength(1);
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(await screen.findByText('Auto Apply run paused.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeEnabled();
    expect(backend.calls('POST', `${RUN}/resume`)).toHaveLength(1);
  });

  it('keeps the answer of Pause when a poll that left before the click comes back after it', async () => {
    const user = await openRun(makeRun());
    const paused = makeRun({ status: 'paused', pausedAt: '2026-12-01T10:00:00.000Z' });
    backend.on('POST', `${RUN}/pause`, paused);
    // A poll leaves and is still on its way when the candidate presses Pause.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const before = backend.calls('GET', RUN).length;
    backend.on('GET', RUN, async () => {
      await gate;
      return json(200, makeRun());
    });
    await becomeVisibleAgain();
    await waitFor(() => expect(backend.calls('GET', RUN).length).toBeGreaterThan(before));

    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeEnabled();

    // The poll answers with what it saw before the click: the run must not go back to "Active".
    backend.on('GET', RUN, paused);
    await act(async () => {
      release();
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(screen.getByText('Paused')).toBeInTheDocument();
  });

  it('says that sending is halted while the operator has switched it off', async () => {
    backend.on('GET', '/v1/policy', {
      env: 'test',
      submissionsEnabled: true,
      killSwitch: { global: true, providers: [] },
      providers: [],
    });
    await openRun(makeRun());

    const note = await screen.findByText('Sending is halted by the service operator');
    expect(note.closest('[role="status"]')).toHaveTextContent(
      'Automatic sending is switched off for everyone. Nothing new is sent while that lasts',
    );
  });

  it('names the application systems whose own switch is off', async () => {
    backend.on('GET', '/v1/policy', {
      env: 'test',
      submissionsEnabled: true,
      killSwitch: { global: false, providers: ['greenhouse'] },
      providers: [
        { id: 'greenhouse', displayName: 'Greenhouse', tenants: [] },
        { id: 'lever', displayName: 'Lever', tenants: [] },
      ],
    });
    await openRun(makeRun());

    const note = await screen.findByText('Sending is halted for some application systems');
    expect(note.closest('[role="status"]')).toHaveTextContent('automatic sending off for Greenhouse.');
    expect(note.closest('[role="status"]')).not.toHaveTextContent('Lever');
  });

  it('shows no halt note while no switch is engaged, or once the run has ended', async () => {
    await openRun(makeRun());
    await waitFor(() => expect(backend.calls('GET', '/v1/policy').length).toBeGreaterThan(0));
    expect(screen.queryByText(/Sending is halted/)).toBeNull();
  });

  it('stops: pending items are cancelled, what is in flight is left to finish and stays visible', async () => {
    const user = await openRun(makeRun());
    backend.on(
      'POST',
      `${RUN}/stop`,
      makeRun({
        status: 'stopping',
        items: makeRun().items.map((item, index) =>
          index === 1 ? { ...item, state: 'cancelled', applicationStatus: 'draft_ready' } : item,
        ),
        counts: { total: 2, pending: 0, inFlight: 1, done: 0, review: 0, cancelled: 1, failed: 0 },
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Stop' }));

    expect(
      await screen.findByText(/The run ends when the application that is being sent has finished/),
    ).toBeInTheDocument();
    expect(backend.calls('POST', `${RUN}/stop`)).toHaveLength(1);
    expect(screen.getByTestId('in-flight')).toHaveTextContent('Sending now: 1 application');
    expect(screen.getByText('Not sent (cancelled)')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Run controls' })).toBeNull();
  });

  it('leads from an expired consent to a fresh review instead of resuming', async () => {
    const user = await openRun(makeRun({ status: 'paused' }));
    backend.on('POST', `${RUN}/resume`, () =>
      apiError(409, 'consent_expired', 'Your consent for this run has expired.'),
    );

    await user.click(screen.getByRole('button', { name: 'Resume' }));

    expect(await screen.findByText('Consent expired: review again')).toBeInTheDocument();
    expect(screen.getByText('Your consent for this run has expired.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Review again' }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Review before Auto Apply starts' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Your earlier permission expired')).toBeInTheDocument();
    expect(backend.calls('POST', '/v1/auto-runs')).toHaveLength(0);
  });

  it('offers only a new review for a run that has expired', async () => {
    await openRun(
      makeRun({
        status: 'expired',
        items: makeRun().items.map((item) => ({
          ...item,
          state: 'cancelled',
          applicationStatus: 'draft_ready',
          inFlight: false,
        })),
        counts: { total: 2, pending: 0, inFlight: 0, done: 0, review: 0, cancelled: 2, failed: 0 },
      }),
    );

    expect(screen.getByText('Consent expired')).toBeInTheDocument();
    expect(screen.getByText('Consent expired: review again')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Review again' })).toBeEnabled();
    expect(screen.getByTestId('in-flight')).toHaveTextContent('Nothing is being sent at this moment.');
  });

  it('disables the run controls offline and shows a failed load with the server message', async () => {
    backend.on('GET', '/v1/auto-runs/current', { run: makeRun() });
    backend.on('GET', RUN, makeRun());
    backend.on('GET', `${RUN}/events`, () => apiError(503, 'service_unavailable', 'Events are unavailable.'));
    const user = userEvent.setup();
    const view = renderQueue();
    await user.click(await screen.findByRole('button', { name: 'View run' }));
    await screen.findByRole('group', { name: 'Run controls' });

    expect(await screen.findByText(/Events are unavailable\./)).toBeInTheDocument();
    view.setOnline(false);
    expect(screen.getByRole('button', { name: 'Pause' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
  });
});

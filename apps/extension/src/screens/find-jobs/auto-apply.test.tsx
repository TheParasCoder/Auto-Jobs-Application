// @vitest-environment jsdom
// Jobs: the Reset button, the Auto apply switch (with its one-time permission screen) and the live
// strip that says what is prepared, what is sent automatically and what waits for the candidate.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AutoRun, GuidedQueue } from '@jaa/contracts';
import { installChromeMock, type ChromeMock } from '../../../test/chrome-mock';
import { apiError, json, tokens } from '../../../test/fake-api';
import { writeSession } from '../../lib/session-store';
import { clearIntents, peekIntent, requestIntent } from '../../state/intents';
import { clearQueryCache } from '../../state/query';
import { guidedForYou, preparingSince, stripLines } from './AutoApply';
import {
  application,
  autoApplyState,
  autoPreview,
  createServer,
  IDS,
  job,
  renderScreen,
  result,
  searchRun,
  type Harness,
} from './testing/support';

let mock: ChromeMock;
let server: Harness;

beforeEach(async () => {
  mock = installChromeMock();
  await writeSession(tokens('x'));
  server = createServer();
});
afterEach(() => {
  clearQueryCache();
  clearIntents();
});

const APP = (n: number): string => `9c4d2b7a-5e1f-4c3a-8b2d-1a0f9e8d7c0${n}`;

const CV = { resumeId: '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11', filename: 'asha-cv.pdf', versionNo: 2 };
const preview = () => autoPreview({ cv: CV });

const consent = {
  valid: true,
  reason: null,
  expiresAt: '2026-12-13T09:00:00.000Z',
  cvAssetId: '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11',
  perRunCap: 5,
  perDayCap: 10,
};

function activeRun(): AutoRun {
  const item = (n: number, company: string, state: AutoRun['items'][number]['state']) => ({
    applicationId: APP(n),
    job: job({ company }),
    state,
    applicationStatus: state === 'done' ? ('submitted' as const) : ('queued' as const),
    inFlight: state === 'in_flight',
  });
  return {
    id: '7b0c3f3e-2c57-4d0c-9c61-3f6f1f6f0a09',
    status: 'active',
    caps: { perRun: 5, perDay: 10 },
    sentCount: 1,
    expiresAt: '2026-12-07T09:00:00.000Z',
    items: [
      item(1, 'Contoso', 'done'),
      item(2, 'Acme Networks', 'in_flight'),
      item(3, 'Fabrikam', 'pending'),
    ],
    counts: { total: 3, pending: 1, inFlight: 1, done: 1, review: 0, cancelled: 0, failed: 0 },
    createdAt: '2026-12-06T09:05:00.000Z',
    pausedAt: null,
    stoppedAt: null,
    completedAt: null,
  };
}

const guided = (total: number, autoEligible = 0): GuidedQueue => ({
  items: Array.from({ length: Math.min(total, 5) }, (_, index) => ({
    application: application({ id: APP(index + 1), status: 'draft_ready', bucket: 'ready' }),
    handoff: null,
    handoffBlockedReason: null,
    score: 80,
    autoEligible: index < autoEligible,
  })),
  total,
});

describe('Jobs: Reset', () => {
  it('goes back to the job wishes, clears the results and forgets the last search', async () => {
    const user = userEvent.setup();
    server.state.latestRun = searchRun();
    server.state.pages.set('', { items: [result()], nextCursor: null });
    renderScreen();
    expect(await screen.findByRole('article', { name: /Senior Backend Engineer/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remove Backend Engineer' }));
    const reset = screen.getByRole('button', { name: 'Reset' });
    expect(reset).toHaveAccessibleDescription('Back to your job wishes and filters. Clears the results.');
    await user.click(reset);

    expect(screen.queryByRole('article', { name: /Senior Backend Engineer/ })).toBeNull();
    expect(screen.getByRole('heading', { name: 'No search yet' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Job titles for this search' })).getByText('Backend Engineer'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find jobs' })).toBeEnabled();
    await waitFor(async () =>
      expect(await mock.api.storage.local.get('jaa.prefs')).toMatchObject({
        'jaa.prefs': { lastSearchRunId: null, hiddenSearchRunId: IDS.run },
      }),
    );
  });

  it('keeps a cleared search hidden when the screen opens again', async () => {
    await mock.api.storage.local.set({ 'jaa.prefs': { hiddenSearchRunId: IDS.run } });
    server.state.latestRun = searchRun();
    server.state.pages.set('', { items: [result()], nextCursor: null });
    renderScreen();
    expect(await screen.findByRole('heading', { name: 'No search yet' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: /Senior Backend Engineer/ })).toBeNull();
  });

  it('shows the cleared search again when Home asks for its matches', async () => {
    await mock.api.storage.local.set({ 'jaa.prefs': { hiddenSearchRunId: IDS.run } });
    server.state.latestRun = searchRun();
    server.state.pages.set('', { items: [result()], nextCursor: null });
    requestIntent('show-latest-search');
    renderScreen();
    expect(await screen.findByRole('article', { name: /Senior Backend Engineer/ })).toBeInTheDocument();
    expect(peekIntent('show-latest-search')).toBe(false);
    await waitFor(async () =>
      expect(await mock.api.storage.local.get('jaa.prefs')).toMatchObject({
        'jaa.prefs': { hiddenSearchRunId: null },
      }),
    );
  });
});

describe('Jobs: the Auto apply switch', () => {
  it('shows the permission screen the first time, then turns on with the consent', async () => {
    const user = userEvent.setup();
    server.on('POST /v1/auto-runs/preview', () => json(200, preview()));
    server.on('PUT /v1/auto-apply', () =>
      json(200, autoApplyState({ enabled: true, enabledAt: '2026-12-06T10:00:00.000Z', consent })),
    );
    renderScreen();
    const toggle = await screen.findByRole('switch', { name: 'Auto apply' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAccessibleDescription('Off: you apply to each job yourself.');
    await waitFor(() => expect(toggle).toBeEnabled());

    await user.click(toggle);
    expect(await screen.findByRole('heading', { name: 'Turn on Auto apply' })).toBeInTheDocument();
    expect(server.calls('PUT', /^\/v1\/auto-apply$/)).toHaveLength(0);
    expect(screen.getByText('The others wait for you to press Submit on their site.')).toBeInTheDocument();

    // Nothing is turned on without the tick.
    await user.click(await screen.findByRole('button', { name: 'Turn on Auto apply' }));
    expect(await screen.findByText(/Tick the box first. Nothing is sent without it./)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /allow Auto apply to send applications/ }));
    await user.click(screen.getByRole('button', { name: 'Turn on Auto apply' }));

    await waitFor(() => expect(server.calls('PUT', /^\/v1\/auto-apply$/)).toHaveLength(1));
    expect(server.calls('PUT', /^\/v1\/auto-apply$/)[0]?.body).toEqual({
      enabled: true,
      consent: {
        cvAssetId: CV.resumeId,
        perRunCap: 5,
        perDayCap: 10,
        expiresAt: '2026-12-07T09:00:00.000Z',
        consent: { textVersion: 'v1', acknowledged: true },
      },
    });
    const on = await screen.findByRole('switch', { name: 'Auto apply' });
    expect(on).toHaveAttribute('aria-checked', 'true');
    expect(on).toHaveAccessibleDescription('On: allowed employers get it sent for you. Others wait for you.');
  });

  it('turns off and on again without asking while the permission is valid', async () => {
    const user = userEvent.setup();
    server.state.autoApply = autoApplyState({ enabled: true, consent });
    server.on('PUT /v1/auto-apply', (request) =>
      json(200, autoApplyState({ enabled: (request.body as { enabled: boolean }).enabled, consent })),
    );
    renderScreen();
    const toggle = await screen.findByRole('switch', { name: 'Auto apply' });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(server.calls('PUT', /^\/v1\/auto-apply$/).map((call) => call.body)).toEqual([
      { enabled: false },
      { enabled: true },
    ]);
    expect(screen.queryByRole('heading', { name: 'Turn on Auto apply' })).toBeNull();
  });

  it('asks for the permission again when the server says it is needed', async () => {
    const user = userEvent.setup();
    server.state.autoApply = autoApplyState({ consent });
    server.on('PUT /v1/auto-apply', () =>
      apiError(409, 'consent_required', 'Your permission is needed first.'),
    );
    server.on('POST /v1/auto-runs/preview', () => json(200, preview()));
    renderScreen();
    const toggle = await screen.findByRole('switch', { name: 'Auto apply' });
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);
    expect(await screen.findByRole('heading', { name: 'Turn on Auto apply' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to jobs' }));
    expect(await screen.findByRole('switch', { name: 'Auto apply' })).toBeVisible();
  });

  it('offers a renewal when the permission ended, and Home can ask for it', async () => {
    server.state.autoApply = autoApplyState({
      enabled: true,
      consent: { ...consent, valid: false, reason: 'consent_expired' },
    });
    server.on('POST /v1/auto-runs/preview', () => json(200, preview()));
    requestIntent('auto-apply-consent');
    renderScreen();
    expect(await screen.findByRole('heading', { name: 'Turn on Auto apply' })).toBeInTheDocument();
    expect(peekIntent('auto-apply-consent')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Back to jobs' }));
    expect(await screen.findByRole('button', { name: 'Renew permission' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Auto apply' })).toHaveAccessibleDescription(
      'Your permission ended. Renew it to keep going.',
    );
  });

  it('cannot be switched while offline', async () => {
    renderScreen({ online: false });
    expect(await screen.findByRole('switch', { name: 'Auto apply' })).toBeDisabled();
  });
});

describe('Jobs: the live strip', () => {
  it('says what is prepared, what is sent for you and what needs you, and Start opens guided mode', async () => {
    const user = userEvent.setup();
    server.state.autoApply = autoApplyState({ enabled: true, consent });
    server.state.latestRun = searchRun();
    server.on('GET /v1/applications', () =>
      json(200, {
        items: [
          application({ id: APP(4), createdAt: '2026-12-06T09:00:05.000Z' }),
          application({ id: APP(5), createdAt: '2026-12-06T09:00:05.000Z' }),
          // Saved by hand before this search: not part of it.
          application({ id: APP(6), createdAt: '2026-12-01T09:00:00.000Z' }),
        ],
        nextCursor: null,
      }),
    );
    server.on('GET /v1/auto-runs/current', () => json(200, { run: activeRun() }));
    server.on('GET /v1/applications/guided', () => json(200, guided(8)));
    const view = renderScreen();

    const strip = await screen.findByRole('region', { name: 'Auto apply progress' });
    await waitFor(() =>
      expect(
        within(strip)
          .getAllByRole('listitem')
          .map((line) => line.textContent),
      ).toEqual([
        'Preparing 2 jobs…',
        'Automatic: Sending 2 of 3 to Acme Networks',
        'You: 8 jobs need you to press Submit on their siteStart',
      ]),
    );
    expect(server.calls('GET', /^\/v1\/applications$/)[0]?.url.searchParams.get('status')).toBe(
      'shortlisted',
    );
    await user.click(within(strip).getByRole('button', { name: 'Start' }));
    expect(peekIntent('guided')).toBe(true);
    expect(view.navigate).toHaveBeenCalledWith('review-queue');
  });

  it('is not shown while the switch is off', async () => {
    server.state.latestRun = searchRun();
    renderScreen();
    await screen.findByRole('switch', { name: 'Auto apply' });
    expect(screen.queryByRole('region', { name: 'Auto apply progress' })).toBeNull();
    expect(server.calls('GET', /^\/v1\/applications\/guided$/)).toHaveLength(0);
  });
});

describe('stripLines', () => {
  it('says so when nothing can be sent here, and counts every ready job as yours', () => {
    expect(
      stripLines({ preparing: 0, run: null, guided: guided(3, 2), submissionsEnabled: false }).map(
        (line) => line.text,
      ),
    ).toEqual([
      'Nothing is sent for you here yet. Ready jobs wait for you.',
      '3 jobs need you to press Submit on their site',
    ]);
    expect(guidedForYou(guided(3, 2), true)).toBe(1);
    expect(stripLines({ preparing: 1, run: null, guided: null, submissionsEnabled: true })).toEqual([
      expect.objectContaining({ id: 'preparing', text: 'Preparing 1 job…' }),
    ]);
  });

  it('reports a paused run without "Sending"', () => {
    const run = { ...activeRun(), status: 'paused' as const };
    expect(stripLines({ preparing: 0, run, guided: null, submissionsEnabled: true })[0]?.text).toBe(
      'Sending paused: 1 of 3 sent',
    );
  });

  it('preparingSince counts only saved jobs from this search', () => {
    expect(
      preparingSince(
        [
          application({ createdAt: '2026-12-06T09:00:01.000Z' }),
          application({ createdAt: '2026-12-05T09:00:00.000Z' }),
          application({ status: 'draft_ready', createdAt: '2026-12-06T09:00:01.000Z' }),
        ],
        '2026-12-06T09:00:00.000Z',
      ),
    ).toBe(1);
  });
});

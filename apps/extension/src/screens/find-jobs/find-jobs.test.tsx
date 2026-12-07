// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installChromeMock, type ChromeMock } from '../../../test/chrome-mock';
import { apiError, json, tokens } from '../../../test/fake-api';
import { ApiError } from '../../lib/api-client';
import { writeSession } from '../../lib/session-store';
import { clearQueryCache } from '../../state/query';
import { reasonChips } from './labels';
import { importErrors } from './ManualImportDialog';
import { onQueueFocusRequest, peekQueueFocus, requestQueueFocus, takeQueueFocus } from './queue-handoff';
import {
  application,
  autoPreview,
  board,
  createServer,
  IDS,
  job,
  jobDetail,
  match,
  portal,
  preferences,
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
  takeQueueFocus();
});

const ZERO = { postingsFound: 0, uniqueMatches: 0, ready: 0, needsReview: 0, excluded: 0 };

/** A finished latest search with one page of results. */
function withResults(items = [result()], nextCursor: string | null = null): void {
  server.state.latestRun = searchRun();
  server.state.pages.set('', { items, nextCursor });
}

const card = (name: RegExp = /Senior Backend Engineer/): Promise<HTMLElement> =>
  screen.findByRole('article', { name });

const liveRegion = (): HTMLElement => screen.getByTestId('live-region');

const findJobsButton = (): Promise<HTMLElement> => screen.findByRole('button', { name: 'Find jobs' });

const openDetails = async (article: HTMLElement): Promise<HTMLElement> => {
  await userEvent.click(within(article).getByRole('button', { name: /open job details/ }));
  return screen.findByRole('region', { name: 'Job details' });
};

describe('Jobs: the search card', () => {
  it('shows loading states first, then the saved titles, places and filter, and no search yet', async () => {
    renderScreen();
    expect(screen.getByText('Loading your search settings…')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Find jobs' })).toBeInTheDocument();

    const titles = await screen.findByRole('list', { name: 'Job titles for this search' });
    expect(
      within(titles)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Backend Engineer×', 'Platform Engineer×']);
    expect(screen.getByText('From your job wishes.')).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Locations for this search' })).getByText(
        'Dubai, United Arab Emirates',
      ),
    ).toBeInTheDocument();
    // The filter sits in "Filters" and is explained in plain words.
    expect(screen.getByRole('radio', { name: 'All jobs' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Easy apply only' })).not.toBeChecked();
    expect(screen.getByRole('group', { name: 'Which jobs?' })).toHaveAccessibleDescription(
      /only filters the list.*never lets us apply for you/,
    );
    expect(screen.getByText('Filters').closest('details')).not.toHaveAttribute('open');
    expect(await screen.findByRole('heading', { name: 'No search yet' })).toBeInTheDocument();
    expect(await findJobsButton()).toBeEnabled();
    // No search: nothing asks for results.
    expect(server.calls('GET', /\/results$/)).toHaveLength(0);
  });

  it('uses the CV suggestions when the job wishes name no titles, and says so', async () => {
    server.state.preferences = preferences({ targetTitles: [], routeFilter: 'easy_onsite' });
    renderScreen();

    const titles = await screen.findByRole('list', { name: 'Job titles for this search' });
    expect(within(titles).getByText('Software Engineer')).toBeInTheDocument();
    expect(screen.getByText('Job titles suggested from your CV.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Easy apply only' })).toBeChecked();
  });

  it('shows the server message when the search settings cannot be loaded, with a retry', async () => {
    server.on('GET /v1/preferences', () => apiError(503, 'service_unavailable', 'Preferences are resting.'));
    renderScreen();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your search settings could not be loaded');
    expect(alert).toHaveTextContent('Preferences are resting.');
    expect(screen.queryByRole('button', { name: 'Find jobs' })).toBeNull();

    server.state.overrides.delete('GET /v1/preferences');
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await findJobsButton()).toBeInTheDocument();
  });

  it('edits titles and places with the keyboard: Enter adds, Remove returns focus, duplicates are refused', async () => {
    const user = userEvent.setup();
    renderScreen();
    const input = await screen.findByRole('textbox', { name: 'Add a job title' });

    await user.type(input, 'Site Reliability Engineer{Enter}');
    const titles = screen.getByRole('list', { name: 'Job titles for this search' });
    expect(within(titles).getByText('Site Reliability Engineer')).toBeInTheDocument();
    expect(input).toHaveValue('');
    expect(
      screen.getByText('Changed for this search only. Your job wishes stay as they are.'),
    ).toBeInTheDocument();

    await user.type(input, 'backend engineer{Enter}');
    expect(input).toHaveAccessibleDescription(/That title is already in the list/);
    expect(input).toBeInvalid();
    await user.clear(input);

    const remove = within(titles).getByRole('button', { name: 'Remove Platform Engineer' });
    remove.focus();
    await user.keyboard('{Enter}');
    expect(within(titles).queryByText('Platform Engineer')).toBeNull();
    await waitFor(() => expect(input).toHaveFocus());

    // Adding a place is one click away, behind "Add a place".
    await user.click(screen.getByText('Add a place'));
    const country = screen.getByRole('textbox', { name: 'Country code' });
    await user.type(country, 'zz{Enter}');
    expect(country).toHaveAccessibleDescription(/not a known two-letter country code/);
    await user.clear(country);
    await user.type(country, 'in');
    expect(country).toHaveAccessibleDescription(/India/);
    await user.type(screen.getByRole('textbox', { name: 'City (optional)' }), 'Pune{Enter}');
    expect(
      within(screen.getByRole('list', { name: 'Locations for this search' })).getByText('Pune, India'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(
      within(screen.getByRole('list', { name: 'Job titles for this search' })).getByText('Platform Engineer'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Pune, India')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled();
  });

  it('does not start a search with an emptied title list', async () => {
    const user = userEvent.setup();
    server.state.preferences = preferences({ targetTitles: ['Backend Engineer'] });
    renderScreen();

    await user.click(await screen.findByRole('button', { name: 'Remove Backend Engineer' }));

    const start = await findJobsButton();
    expect(start).toBeDisabled();
    expect(start).toHaveAccessibleDescription('Add a job title first, or press Reset.');
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(await findJobsButton()).toBeEnabled();
  });
});

describe('Jobs: starting a search', () => {
  it('starts with the saved settings, shows progress, polls until the run finishes and announces it', async () => {
    let reads = 0;
    server.on('POST /v1/searches', () =>
      json(
        202,
        searchRun({ id: IDS.run2, status: 'queued', counts: ZERO, startedAt: null, finishedAt: null }),
      ),
    );
    server.on(`GET /v1/searches/${IDS.run2}`, () => {
      reads += 1;
      return json(
        200,
        reads < 2
          ? searchRun({ id: IDS.run2, status: 'running', counts: ZERO, finishedAt: null })
          : searchRun({ id: IDS.run2, status: 'completed' }),
      );
    });
    server.state.pages.set('', { items: [result()], nextCursor: null });
    renderScreen();

    await userEvent.click(await findJobsButton());

    const started = server.calls('POST', /^\/v1\/searches$/);
    expect(started).toHaveLength(1);
    // Nothing was edited: only the filter is sent, the server uses the saved titles and places.
    expect(started[0]?.body).toEqual({ routeFilter: 'all' });
    expect(started[0]?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);

    expect(await screen.findByText(/(Getting ready|Looking for jobs)…/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Search progress' })).toBeInTheDocument();
    const startButton = screen.getByRole('button', { name: 'Find jobs' });
    expect(startButton).toBeDisabled();
    expect(startButton).toHaveAccessibleDescription('A search is already running.');
    expect(server.calls('GET', /\/results$/)).toHaveLength(0);

    // The next poll finds the run finished.
    expect(
      await screen.findByRole('article', { name: /Senior Backend Engineer/ }, { timeout: 8000 }),
    ).toBeInTheDocument();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('button', { name: 'Find jobs' })).toBeEnabled();
    expect(screen.getByText(/^9 jobs found/)).toBeInTheDocument();
    await waitFor(() => expect(liveRegion()).toHaveTextContent('Search finished: 9 jobs found'));
    expect(server.calls('GET', /\/results$/)[0]?.url.pathname).toBe(`/v1/searches/${IDS.run2}/results`);
    await waitFor(async () =>
      expect(await mock.api.storage.local.get('jaa.prefs')).toMatchObject({
        'jaa.prefs': { lastSearchRunId: IDS.run2 },
      }),
    );
  }, 15_000);

  it('sends edited titles, places and the chosen filter as overrides for this run', async () => {
    const user = userEvent.setup();
    server.on('POST /v1/searches', () =>
      json(
        202,
        searchRun({ id: IDS.run2, status: 'queued', counts: ZERO, startedAt: null, finishedAt: null }),
      ),
    );
    server.state.runs.set(
      IDS.run2,
      searchRun({ id: IDS.run2, status: 'queued', counts: ZERO, finishedAt: null }),
    );
    renderScreen();

    await user.type(await screen.findByRole('textbox', { name: 'Add a job title' }), 'SRE{Enter}');
    await user.click(screen.getByRole('button', { name: 'Remove Dubai, United Arab Emirates' }));
    await user.click(screen.getByRole('radio', { name: 'Easy apply only' }));
    await user.click(screen.getByRole('button', { name: 'Find jobs' }));

    await waitFor(() => expect(server.calls('POST', /^\/v1\/searches$/)).toHaveLength(1));
    expect(server.calls('POST', /^\/v1\/searches$/)[0]?.body).toEqual({
      routeFilter: 'easy_onsite',
      titles: ['Backend Engineer', 'Platform Engineer', 'SRE'],
      locations: [],
    });
  });

  it('shows the error of a failed start and retries the same request with the same idempotency key', async () => {
    server.on('POST /v1/searches', () => {
      throw new TypeError('Failed to fetch');
    });
    renderScreen();

    await userEvent.click(await findJobsButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The search did not start');
    expect(alert).toHaveTextContent('Could not reach the server');

    server.on('POST /v1/searches', () =>
      apiError(409, 'onboarding_incomplete', 'Approve your profile and finish Preferences first.'),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Find jobs' }));
    expect(await screen.findByText('Approve your profile and finish Preferences first.')).toBeInTheDocument();

    const posts = server.calls('POST', /^\/v1\/searches$/);
    expect(posts).toHaveLength(2);
    expect(posts[1]?.headers.get('Idempotency-Key')).toBe(posts[0]?.headers.get('Idempotency-Key'));
  });

  it('names the job lists that failed in one small line when a search finished only partly', async () => {
    server.state.latestRun = searchRun({
      status: 'partial',
      coverage: [
        { boardId: IDS.boardA, state: 'fresh', lastSuccessAt: '2026-12-06T08:00:00.000Z', errorCode: null },
        { boardId: IDS.boardB, state: 'failed', lastSuccessAt: null, errorCode: 'provider_unavailable' },
      ],
    });
    server.state.pages.set('', { items: [result()], nextCursor: null });
    renderScreen();

    const line = (await screen.findByText(/Some job lists did not answer/)).closest('[role="status"]');
    expect(line).toHaveTextContent('Some job lists did not answer: Blue Harbor. A few jobs may be missing.');
    expect(line).not.toHaveTextContent('Northwind Labs');
    // Partial results are still listed.
    expect(await card()).toBeInTheDocument();
  });

  it('shows a failed search as a problem with its error and no results', async () => {
    server.state.latestRun = searchRun({ status: 'failed', errorCode: 'source_unavailable', counts: ZERO });
    renderScreen();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The search did not work');
    expect(alert).toHaveTextContent('source_unavailable');
    expect(screen.queryByRole('heading', { name: 'Your matches' })).toBeNull();
    expect(server.calls('GET', /\/results$/)).toHaveLength(0);
  });
});

describe('Jobs: result cards', () => {
  it('shows a colourful card: match badge, how you apply, short reasons, and one Apply button', async () => {
    withResults([
      result({
        match: match({
          signals: {
            ...match().signals,
            skills: { ...match().signals.skills, matched: ['Fortinet', 'Cisco ASA', 'Python'] },
            location: { ...match().signals.location, matched: ['Dubai'] },
            experience: { ...match().signals.experience, matched: ['5+ years'] },
          },
        }),
      }),
      result({
        job: job({
          id: IDS.job2,
          title: 'Data Engineer',
          company: 'Blue Harbor',
          compensation: null,
          status: 'stale',
          sourceKind: 'manual',
          route: { type: 'external', evidence: { source: 'user_label', detail: 'you marked it' } },
        }),
        match: match({
          score: 41,
          coverage: 0.35,
          classification: 'excluded',
          reasons: [],
          missingRequirements: [],
          dealBreakers: ['Company is on your exclude list'],
        }),
        sourceLabel: 'manual',
        aliasCount: 3,
      }),
    ]);
    renderScreen();

    const first = await card(/Senior Backend Engineer/);
    expect(first).toHaveTextContent('Northwind Labs');
    expect(first).toHaveTextContent('Dubai, UAE · Hybrid');
    expect(first).toHaveTextContent('Great match 83%');
    expect(within(first).getByText('Easy apply')).toBeInTheDocument();
    expect(
      within(within(first).getByRole('list', { name: 'Why it fits' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['✓ Fortinet', '✓ Cisco ASA', '✓ Dubai']);
    // One main action plus a small Save; no jargon on the card.
    expect(within(first).getByRole('button', { name: 'Apply: Senior Backend Engineer' })).toBeEnabled();
    expect(within(first).getByRole('button', { name: 'Save: Senior Backend Engineer' })).toBeEnabled();
    expect(first).not.toHaveTextContent(/evidence|coverage|route|Feed/i);

    const second = await card(/Data Engineer/);
    expect(second).toHaveTextContent('Not a fit');
    expect(second).not.toHaveTextContent('41');
    expect(within(second).getByText('Company site')).toBeInTheDocument();
    expect(within(second).getByText('Added by you')).toBeInTheDocument();
    expect(within(second).getByText('May be old')).toBeInTheDocument();
    expect(second).toHaveTextContent('Not for you: Company is on your exclude list');

    const query = server.calls('GET', /\/results$/)[0]?.url.searchParams;
    expect(query?.get('route')).toBe('all');
    expect(query?.get('limit')).toBe('20');
    expect(query?.has('classification')).toBe(false);
    expect(query?.has('cursor')).toBe(false);
  });

  it('picks two or three short reasons from what the match found', () => {
    const base = match();
    const withSignals = (skills: string[], place: string[], years: string[]) =>
      match({
        signals: {
          ...base.signals,
          skills: { ...base.signals.skills, matched: skills },
          location: { ...base.signals.location, matched: place },
          experience: { ...base.signals.experience, matched: years },
        },
      });
    expect(reasonChips(withSignals(['Fortinet'], ['Dubai'], ['8+ years']))).toEqual([
      'Fortinet',
      'Dubai',
      '8+ yrs',
    ]);
    expect(reasonChips(withSignals([], [], []))).toEqual([]);
    // Odd answers never break the card.
    expect(reasonChips({ ...base, signals: null } as unknown as typeof base)).toEqual([]);
  });

  it('applies the filters on the server: Easy apply only and the group', async () => {
    const user = userEvent.setup();
    withResults();
    renderScreen();
    await card();

    await user.click(screen.getByRole('radio', { name: 'Easy apply only' }));
    await waitFor(() =>
      expect(
        server
          .calls('GET', /\/results$/)
          .at(-1)
          ?.url.searchParams.get('route'),
      ).toBe('easy_onsite'),
    );

    await user.selectOptions(screen.getByRole('combobox', { name: 'Show' }), 'Check first');
    await waitFor(() =>
      expect(
        server
          .calls('GET', /\/results$/)
          .at(-1)
          ?.url.searchParams.get('classification'),
      ).toBe('needs_review'),
    );
    expect(
      server
        .calls('GET', /\/results$/)
        .at(-1)
        ?.url.searchParams.get('route'),
    ).toBe('easy_onsite');
    // The closed Filters line says what is chosen.
    expect(screen.getByText('Easy apply only · Check first')).toBeInTheDocument();
    // The count does not claim the list is everything the search found.
    expect(await screen.findByText('Showing 1 job with your filters on.')).toBeInTheDocument();
    expect(screen.queryByText(/That is all of them/)).toBeNull();
  });

  it('moves the filter choice with the arrow keys', async () => {
    const user = userEvent.setup();
    renderScreen();
    const all = await screen.findByRole('radio', { name: 'All jobs' });
    all.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('radio', { name: 'Easy apply only' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Easy apply only' })).toHaveFocus();
  });

  it('when Easy apply only hides every job, offers to show all jobs', async () => {
    server.state.preferences = preferences({ routeFilter: 'easy_onsite' });
    withResults([]);
    renderScreen();
    expect(await screen.findByRole('heading', { name: 'No Easy apply jobs this time' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Show all jobs' }));
    expect(screen.getByRole('radio', { name: 'All jobs' })).toBeChecked();
    await waitFor(() =>
      expect(
        server
          .calls('GET', /\/results$/)
          .at(-1)
          ?.url.searchParams.get('route'),
      ).toBe('all'),
    );
  });

  it('when the group filter hides every job, offers to show all matches', async () => {
    const user = userEvent.setup();
    withResults();
    renderScreen();
    await card();
    server.state.pages.set('', { items: [], nextCursor: null });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Show' }), 'Not a fit');

    expect(await screen.findByRole('heading', { name: 'No jobs in this group' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all matches' }));
    expect(screen.getByRole('combobox', { name: 'Show' })).toHaveValue('any');
  });

  it('when nothing was found, "Try a wider place" searches the whole country at once', async () => {
    withResults([]);
    server.on('POST /v1/searches', () =>
      json(
        202,
        searchRun({ id: IDS.run2, status: 'queued', counts: ZERO, startedAt: null, finishedAt: null }),
      ),
    );
    server.state.runs.set(IDS.run2, searchRun({ id: IDS.run2, status: 'queued', counts: ZERO }));
    renderScreen();

    expect(await screen.findByRole('heading', { name: 'No jobs found yet' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try a wider place' }));

    await waitFor(() => expect(server.calls('POST', /^\/v1\/searches$/)).toHaveLength(1));
    expect(server.calls('POST', /^\/v1\/searches$/)[0]?.body).toEqual({
      routeFilter: 'all',
      locations: [{ city: null, country: 'AE' }],
    });
    expect(
      within(screen.getByRole('list', { name: 'Locations for this search' })).getByText(
        'Anywhere in United Arab Emirates',
      ),
    ).toBeInTheDocument();
  });

  it('offers no wider place when no place has a city', async () => {
    server.state.preferences = preferences({ locations: [{ city: null, country: 'AE' }] });
    withResults([]);
    renderScreen();
    expect(await screen.findByRole('heading', { name: 'No jobs found yet' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try a wider place' })).toBeNull();
  });

  it('shows the server message when results cannot be loaded and loads them on retry', async () => {
    withResults();
    server.on('GET /v1/searches/([^/]+)/results', () =>
      apiError(500, 'internal_error', 'Results are unavailable.'),
    );
    renderScreen();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The results could not be loaded');
    expect(alert).toHaveTextContent('Results are unavailable.');
    expect(alert).toHaveTextContent('Reference: req_test_1');

    server.state.overrides.clear();
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await card()).toBeInTheDocument();
  });

  it('loads the next page with Load more and appends it', async () => {
    withResults([result()], 'Y3Vyc29yMg');
    server.state.pages.set('Y3Vyc29yMg', {
      items: [result({ job: job({ id: IDS.job2, title: 'Data Engineer' }) })],
      nextCursor: null,
    });
    renderScreen();
    await card();
    expect(screen.getByText('Showing 1 job. There are more.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));

    expect(await card(/Data Engineer/)).toBeInTheDocument();
    expect(await card(/Senior Backend Engineer/)).toBeInTheDocument();
    expect(
      server
        .calls('GET', /\/results$/)
        .at(-1)
        ?.url.searchParams.get('cursor'),
    ).toBe('Y3Vyc29yMg');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(screen.getByText('Showing 2 jobs. That is all of them.')).toBeInTheDocument();
    await waitFor(() => expect(liveRegion()).toHaveTextContent('1 more results loaded'));
  });

  it('keeps the loaded page and shows the server message when Load more fails', async () => {
    withResults([result()], 'Y3Vyc29yMg');
    renderScreen();
    await card();
    server.on('GET /v1/searches/([^/]+)/results', () =>
      apiError(429, 'rate_limited', 'Too many requests. Wait a moment.'),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests. Wait a moment.');
    expect(await card()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeEnabled();
  });
});

describe('Jobs: actions on a job', () => {
  it('Save creates the application once and shows it on the card', async () => {
    withResults();
    server.on('POST /v1/applications', () => json(200, application()));
    renderScreen();
    const article = await card();

    await userEvent.click(within(article).getByRole('button', { name: 'Save: Senior Backend Engineer' }));

    const saved = await within(article).findByRole('button', { name: 'Saved: Senior Backend Engineer' });
    expect(saved).toBeDisabled();
    const posts = server.calls('POST', /^\/v1\/applications$/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ jobId: IDS.job1 });
    expect(posts[0]?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(within(article).getByText('Saved')).toBeInTheDocument();
    await waitFor(() => expect(liveRegion()).toHaveTextContent('Saved Senior Backend Engineer'));
  });

  it('shows the server message when Save is refused and retries with the same idempotency key', async () => {
    withResults();
    server.on('POST /v1/applications', () => apiError(409, 'job_expired', 'This posting is no longer open.'));
    renderScreen();
    const article = await card();

    await userEvent.click(within(article).getByRole('button', { name: 'Save: Senior Backend Engineer' }));
    expect(await within(article).findByRole('alert')).toHaveTextContent(
      'Saving did not work: This posting is no longer open.',
    );

    server.on('POST /v1/applications', () => json(200, application()));
    await userEvent.click(within(article).getByRole('button', { name: 'Save: Senior Backend Engineer' }));
    await within(article).findByRole('button', { name: 'Saved: Senior Backend Engineer' });
    expect(within(article).queryByRole('alert')).toBeNull();
    const posts = server.calls('POST', /^\/v1\/applications$/);
    expect(posts[1]?.headers.get('Idempotency-Key')).toBe(posts[0]?.headers.get('Idempotency-Key'));
  });

  it('Apply creates the application when needed and opens it in Applied with the answers', async () => {
    withResults();
    server.on('POST /v1/applications', () => json(200, application()));
    server.on('POST /v1/applications/([^/]+)/draft', () =>
      json(200, { ...application({ status: 'draft_ready', bucket: 'ready' }), draft: null }),
    );
    const { navigate } = renderScreen();
    const article = await card();

    await userEvent.click(within(article).getByRole('button', { name: 'Apply: Senior Backend Engineer' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('review-queue'));
    expect(server.calls('POST', /^\/v1\/applications$/)[0]?.body).toEqual({ jobId: IDS.job1 });
    // The answers are filled in before the application opens.
    expect(server.calls('POST', /\/draft$/)).toHaveLength(1);
    expect(peekQueueFocus()).toBe(IDS.app1);
    expect(takeQueueFocus()).toBe(IDS.app1);
    expect(takeQueueFocus()).toBeNull();
  });

  it('Apply on a saved job fills in the answers too, and still opens it when that fails', async () => {
    withResults([result({ application: { id: IDS.app1, status: 'shortlisted' } })]);
    server.on('POST /v1/applications/([^/]+)/draft', () =>
      json(503, { error: { code: 'service_unavailable', message: 'Try again.', requestId: 'r' } }),
    );
    const { navigate } = renderScreen();
    const article = await card();

    await userEvent.click(within(article).getByRole('button', { name: 'Apply: Senior Backend Engineer' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('review-queue'));
    expect(server.calls('POST', /\/draft$/).length).toBeGreaterThan(0);
    expect(server.calls('POST', /^\/v1\/applications$/)).toHaveLength(0);
    expect(takeQueueFocus()).toBe(IDS.app1);
  });

  it('Apply reuses an existing application without creating one', async () => {
    withResults([result({ application: { id: IDS.app1, status: 'needs_review' } })]);
    const { navigate } = renderScreen();
    const article = await card();
    expect(within(article).getByText('Waiting for you')).toBeInTheDocument();
    expect(within(article).getByRole('button', { name: 'Saved: Senior Backend Engineer' })).toBeDisabled();

    await userEvent.click(within(article).getByRole('button', { name: 'Apply: Senior Backend Engineer' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('review-queue'));
    expect(server.calls('POST', /^\/v1\/applications$/)).toHaveLength(0);
    expect(takeQueueFocus()).toBe(IDS.app1);
  });

  it('shows automatic sending as not available, kindly, with the reasons the server gave', async () => {
    withResults();
    server.state.jobs.set(IDS.job1, jobDetail());
    renderScreen();
    const article = await card();

    // Not offered on the card at all.
    expect(within(article).queryByRole('button', { name: /Add to Auto Apply/ })).toBeNull();

    const detail = await openDetails(article);
    const note = (await within(detail).findByText('Automatic sending is not available')).closest(
      '.jaa-card',
    ) as HTMLElement;
    expect(note).toHaveClass('jaa-card--info');
    expect(note).toHaveTextContent('You can apply yourself.');
    expect(note).toHaveTextContent('No submit permission for this employer');
    expect(within(detail).queryByRole('button', { name: /Add to Auto Apply/ })).toBeNull();
    expect(within(detail).queryByRole('alert')).toBeNull();
  });

  it('Add to Auto Apply creates the application, prepares the draft and asks the server whether it is eligible', async () => {
    withResults([result({ match: match({ autoEligible: true, autoBlockers: [] }) })]);
    server.on('POST /v1/applications', () => json(200, application()));
    server.on('POST /v1/applications/([^/]+)/draft', () =>
      json(200, {
        ...application({ status: 'draft_ready', bucket: 'ready' }),
        draft: null,
        autoEligibility: { eligible: true, blockers: [] },
        inFlight: false,
        receipt: null,
      }),
    );
    server.on('POST /v1/auto-runs/preview', () =>
      json(
        200,
        autoPreview({
          eligible: [
            {
              applicationId: IDS.app1,
              job: job(),
              provider: 'greenhouse',
              tenant: 'northwind',
              employer: 'Northwind Labs',
            },
          ],
        }),
      ),
    );
    const { navigate } = renderScreen();
    const article = await card();

    await userEvent.click(
      within(article).getByRole('button', { name: 'Add to Auto Apply: Senior Backend Engineer' }),
    );

    expect(
      await within(article).findByText(/On the Auto Apply list\. Nothing is sent until you check it/),
    ).toBeInTheDocument();
    expect(server.calls('POST', /^\/v1\/applications$/)[0]?.body).toEqual({ jobId: IDS.job1 });
    expect(server.calls('POST', /\/draft$/)[0]?.url.pathname).toBe(`/v1/applications/${IDS.app1}/draft`);
    expect(server.calls('POST', /^\/v1\/auto-runs\/preview$/)[0]?.body).toEqual({
      applicationIds: [IDS.app1],
    });
    // No run is started from here.
    expect(server.calls('POST', /^\/v1\/auto-runs$/)).toHaveLength(0);
    expect(within(article).getByText('Ready to apply')).toBeInTheDocument();
    expect(within(article).queryByRole('button', { name: /Add to Auto Apply/ })).toBeNull();

    await userEvent.click(within(article).getByRole('button', { name: 'Open Applied' }));
    expect(navigate).toHaveBeenCalledWith('review-queue');
    expect(peekQueueFocus()).toBeNull();
  });

  it('shows the reasons of the check, kindly, when the server says the job cannot be sent automatically', async () => {
    withResults([
      result({
        match: match({ autoEligible: true, autoBlockers: [] }),
        application: { id: IDS.app1, status: 'needs_review' },
      }),
    ]);
    server.on('POST /v1/auto-runs/preview', () =>
      json(
        200,
        autoPreview({
          notEligible: [
            { applicationId: IDS.app1, job: job(), blockers: ['Two questions still need your answer'] },
          ],
        }),
      ),
    );
    renderScreen();
    const article = await card();

    await userEvent.click(
      within(article).getByRole('button', { name: 'Add to Auto Apply: Senior Backend Engineer' }),
    );

    expect(await within(article).findByText('Two questions still need your answer')).toBeInTheDocument();
    expect(within(article).getByText('Automatic sending is not available')).toBeInTheDocument();
    expect(within(article).queryByRole('button', { name: /Add to Auto Apply/ })).toBeNull();
    // A draft exists already: it is not prepared again.
    expect(server.calls('POST', /\/draft$/)).toHaveLength(0);
    expect(within(article).queryByText(/On the Auto Apply list/)).toBeNull();
  });

  it('disables every action on a closed job and says why', async () => {
    withResults([
      result({ job: job({ status: 'expired' }), match: match({ autoEligible: true, autoBlockers: [] }) }),
    ]);
    renderScreen();
    const article = await card();

    for (const name of ['Save', 'Apply', 'Add to Auto Apply']) {
      const button = within(article).getByRole('button', { name: `${name}: Senior Backend Engineer` });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(/This job is closed/);
    }
    expect(within(article).getByText('Closed')).toBeInTheDocument();
  });

  it('asks about a look-alike job: merge removes it (with undo), "not the same" keeps it', async () => {
    const other = job({ id: IDS.job3, title: 'Sr. Backend Engineer', locationText: 'Dubai' });
    withResults([
      result({ probableDuplicateOf: other }),
      result({ job: job({ id: IDS.job2, title: 'Data Engineer' }), probableDuplicateOf: other }),
    ]);
    server.on('POST /v1/jobs/([^/]+)/merge', () => new Response(null, { status: 204 }));
    server.on('DELETE /v1/jobs/([^/]+)/merge', () => new Response(null, { status: 204 }));
    server.on('POST /v1/jobs/([^/]+)/dismiss-duplicate', () => new Response(null, { status: 204 }));
    renderScreen();

    const second = await card(/Data Engineer/);
    const prompt = within(second).getByRole('group', { name: 'Possible duplicate' });
    expect(prompt).toHaveTextContent('Same job as “Sr. Backend Engineer” at Northwind Labs (Dubai)?');
    await userEvent.click(within(prompt).getByRole('button', { name: 'Not the same' }));
    await waitFor(() =>
      expect(within(second).queryByRole('group', { name: 'Possible duplicate' })).toBeNull(),
    );
    const dismissed = server.calls('POST', /dismiss-duplicate$/)[0];
    expect(dismissed?.url.pathname).toBe(`/v1/jobs/${IDS.job2}/dismiss-duplicate`);
    expect(dismissed?.body).toEqual({ ofJobId: IDS.job3 });

    const first = await card(/Senior Backend Engineer/);
    await userEvent.click(
      within(within(first).getByRole('group', { name: 'Possible duplicate' })).getByRole('button', {
        name: 'Same job: merge',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('article', { name: /Senior Backend Engineer/ })).toBeNull(),
    );
    const merged = server.calls('POST', /\/merge$/)[0];
    expect(merged?.url.pathname).toBe(`/v1/jobs/${IDS.job1}/merge`);
    expect(merged?.body).toEqual({ intoJobId: IDS.job3 });
    expect(
      screen.getByText('Merged “Senior Backend Engineer” into “Sr. Backend Engineer”'),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Undo merge' }));
    await waitFor(() => expect(server.calls('DELETE', /\/merge$/)).toHaveLength(1));
    expect(server.calls('DELETE', /\/merge$/)[0]?.url.pathname).toBe(`/v1/jobs/${IDS.job1}/merge`);
    // The list is loaded again, so the job is back.
    expect(await card(/Senior Backend Engineer/)).toBeInTheDocument();
    expect(screen.queryByText(/^Merged “/)).toBeNull();
  });

  it('stops asking about look-alike jobs when that is switched off in Filters', async () => {
    withResults([result({ probableDuplicateOf: job({ id: IDS.job3, title: 'Sr. Backend Engineer' }) })]);
    renderScreen();
    const article = await card();
    expect(within(article).getByRole('group', { name: 'Possible duplicate' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Ask me about look-alike jobs' }));
    expect(within(article).queryByRole('group', { name: 'Possible duplicate' })).toBeNull();
  });

  it('shows the server message when a merge is refused and keeps the job', async () => {
    withResults([result({ probableDuplicateOf: job({ id: IDS.job3, title: 'Sr. Backend Engineer' }) })]);
    server.on('POST /v1/jobs/([^/]+)/merge', () =>
      apiError(409, 'conflict', 'These jobs have different job ids.'),
    );
    renderScreen();
    const article = await card();

    await userEvent.click(within(article).getByRole('button', { name: 'Same job: merge' }));

    expect(await within(article).findByRole('alert')).toHaveTextContent('These jobs have different job ids.');
    expect(within(article).getByRole('group', { name: 'Possible duplicate' })).toBeInTheDocument();
  });
});

describe('Jobs: job view', () => {
  const APPLY_URL = 'https://boards.greenhouse.io/northwind/jobs/4012345/apply';

  it('offers the application page of an open job', async () => {
    withResults();
    server.state.jobs.set(IDS.job1, jobDetail({ applyUrl: APPLY_URL }));
    renderScreen();
    const detail = await openDetails(await card());

    expect(
      await within(detail).findByRole('link', { name: /Open the application page/ }),
    ).toBeInTheDocument();
  });

  it('does not offer the application page of a closed job, but still shows the posting', async () => {
    withResults();
    server.state.jobs.set(
      IDS.job1,
      jobDetail({ status: 'expired', expiredAt: '2026-12-01T00:00:00.000Z', applyUrl: APPLY_URL }),
    );
    renderScreen();
    const detail = await openDetails(await card());

    expect(await within(detail).findByText('This job is closed')).toBeInTheDocument();
    expect(within(detail).getByRole('link', { name: /Open the posting/ })).toBeInTheDocument();
    expect(within(detail).queryByRole('link', { name: /Open the application page/ })).toBeNull();
    expect(within(detail).getByText(/its application page is not offered/)).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Apply: Senior Backend Engineer' })).toBeDisabled();
  });

  it('opens the job, shows the match and its text as plain text, and returns focus to the result on Back', async () => {
    withResults([result({ aliasCount: 3 })]);
    server.state.jobs.set(
      IDS.job1,
      jobDetail({ descriptionText: 'Build services.\n<img src=x onerror=alert(1)> <b>Bold</b> claims.' }),
    );
    renderScreen();
    const article = await card();
    const title = within(article).getByRole('button', { name: /open job details/ });

    title.focus();
    await userEvent.keyboard('{Enter}');

    const detail = await screen.findByRole('region', { name: 'Job details' });
    const heading = await within(detail).findByRole('heading', { level: 3, name: 'Senior Backend Engineer' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(server.calls('GET', /^\/v1\/jobs\//)[0]?.url.pathname).toBe(`/v1/jobs/${IDS.job1}`);
    // Posting text is untrusted: it is text, never markup.
    expect(
      within(detail).getByText(/<img src=x onerror=alert\(1\)> <b>Bold<\/b> claims\./),
    ).toBeInTheDocument();
    expect(detail.querySelector('img')).toBeNull();
    expect(detail.querySelector('b')).toBeNull();
    expect(detail).toHaveTextContent('REQ-77');
    expect(detail).toHaveTextContent(/AED\s25,000 – AED\s32,000 per month/);
    expect(within(detail).getByText('Listed 3 times')).toBeInTheDocument();

    // The full match lives here: score, how sure we are, why it fits, what may be missing.
    const fit = within(detail).getByRole('region', { name: 'Match' });
    expect(fit).toHaveTextContent('Great match 83%');
    expect(fit).toHaveTextContent('We could check 70% of the facts.');
    expect(within(fit).getByRole('heading', { name: 'Why it fits' })).toBeInTheDocument();
    expect(within(fit).getByText('4 of 5 required skills are on your CV')).toBeInTheDocument();
    expect(within(fit).getByRole('heading', { name: 'You may be missing' })).toBeInTheDocument();
    expect(within(fit).getByText('Kubernetes')).toBeInTheDocument();
    expect(within(fit).queryByRole('heading', { name: 'Not for you because' })).toBeNull();
    const how = within(detail).getByRole('region', { name: 'How to apply' });
    expect(how).toHaveTextContent('We know this from the job listing.');
    // The machine-written detail is only a tooltip, never body text.
    expect(how).not.toHaveTextContent('board host');
    expect(within(how).getByTitle('apply link stays on the board host')).toBeInTheDocument();

    expect(
      within(detail).getByRole('link', { name: /Open the posting\s*\(boards\.greenhouse\.io\)/ }),
    ).toBeInTheDocument();
    expect(within(detail).getByRole('link', { name: /Greenhouse/ })).toBeInTheDocument();
    expect(within(detail).getByText(/You check them before anything is sent/)).toBeInTheDocument();
    // The list is hidden while the job is open.
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Find jobs' })).toBeNull();

    await userEvent.click(within(detail).getByRole('button', { name: /Back to results/ }));
    expect(screen.queryByRole('region', { name: 'Job details' })).toBeNull();
    await waitFor(() =>
      expect(
        within(screen.getByRole('article')).getByRole('button', { name: /open job details/ }),
      ).toHaveFocus(),
    );
  });

  it('saves the candidate note on how to apply and shows what we knew before it', async () => {
    withResults();
    server.state.jobs.set(
      IDS.job1,
      jobDetail({
        route: { type: 'unknown', evidence: { source: 'none', detail: '' } },
        sourceRoute: { type: 'unknown', evidence: { source: 'none', detail: '' } },
      }),
    );
    server.on('PUT /v1/jobs/([^/]+)/route-label', () =>
      json(
        200,
        jobDetail({
          route: { type: 'native', evidence: { source: 'user_label', detail: 'your label' } },
          sourceRoute: { type: 'unknown', evidence: { source: 'none', detail: '' } },
          routeLabel: 'native',
        }),
      ),
    );
    renderScreen();
    const detail = await openDetails(await card());
    const how = await within(detail).findByRole('region', { name: 'How to apply' });
    expect(how).toHaveTextContent('Not sure how to apply');
    expect(how).toHaveTextContent('We could not tell yet.');

    const select = within(how).getByRole('combobox', { name: 'Your note: how do you apply?' });
    expect(select).toHaveAccessibleDescription(/We never send anything because of it/);
    await userEvent.selectOptions(select, 'Easy apply (I apply on the site that shows it)');

    await waitFor(() => expect(how).toHaveTextContent('We know this from your own note.'));
    const put = server.calls('PUT', /route-label$/)[0];
    expect(put?.url.pathname).toBe(`/v1/jobs/${IDS.job1}/route-label`);
    expect(put?.body).toEqual({ label: 'native' });
    expect(how).toHaveTextContent(/Without your note: !?Not sure how to apply/);
  });

  it('shows the server message when the job cannot be loaded', async () => {
    withResults();
    renderScreen();
    await userEvent.click(within(await card()).getByRole('button', { name: /open job details/ }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This job could not be loaded');
    expect(alert).toHaveTextContent('No such job.');
    expect(screen.getByRole('button', { name: /Back to results/ })).toBeInTheDocument();
  });
});

describe('Jobs: job sites and adding a job by hand', () => {
  it('shows the four job sites as pills that open only on click', async () => {
    renderScreen();

    const list = await screen.findByRole('list', { name: 'Job portals' });
    expect(
      within(list)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Search on LinkedIn', 'Search on Indeed', 'Search on Naukri', 'Search on Naukrigulf']);
    expect(screen.getByText('We open the site - you apply there.')).toBeInTheDocument();
    // How to use them is one click away.
    expect(
      within(screen.getByRole('list', { name: 'How to use LinkedIn' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Sign in on the portal yourself.',
      'Search for your title.',
      'Copy the link of a job you like.',
    ]);
    expect(screen.getAllByText('Opened for you only. Nothing is read or sent on this site.')).toHaveLength(4);
    expect(mock.api.tabs.create).not.toHaveBeenCalled();

    const linkedin = within(list).getByRole('button', { name: 'Search on LinkedIn' });
    // The destination is known before the click.
    expect(linkedin).toHaveAccessibleDescription('Opens www.linkedin.com in a new tab.');
    await userEvent.click(linkedin);
    await waitFor(() =>
      expect(mock.api.tabs.create).toHaveBeenCalledWith({
        url: 'https://www.linkedin.com/jobs/search/?keywords=Backend%20Engineer',
        active: true,
      }),
    );

    // A site without a ready-made search opens its home page.
    await userEvent.click(within(list).getByRole('button', { name: 'Search on Indeed' }));
    await waitFor(() => expect(mock.api.tabs.create).toHaveBeenCalledTimes(2));
    expect(mock.api.tabs.create.mock.calls[1]?.[0].url).toBe('https://www.indeed.com/');
  });

  it('refuses to open a site link that does not pass the safety check', async () => {
    server.state.portals = [portal({ homeUrl: 'javascript:alert(1)', searchUrl: null })];
    renderScreen();

    const open = await screen.findByRole('button', { name: 'Search on LinkedIn' });
    expect(open).toBeDisabled();
    expect(open).toHaveAccessibleDescription(/did not pass the safety check/);
    expect(mock.api.tabs.create).not.toHaveBeenCalled();
  });

  it('adds a job found on a site: validates, sends the form, then offers the job view', async () => {
    const user = userEvent.setup();
    const created = jobDetail({
      id: IDS.manualJob,
      title: 'Payments Engineer',
      company: 'Cedar Pay',
      sourceKind: 'manual',
      route: { type: 'native', evidence: { source: 'user_label', detail: 'your label' } },
      routeLabel: 'native',
      autoEligibility: { eligible: false, blockers: ['Manual entries are never submitted automatically'] },
    });
    server.on('POST /v1/jobs/manual', () => json(201, created));
    renderScreen();
    await user.click(await screen.findByRole('button', { name: 'Add a job you found there' }));

    const dialog = await screen.findByRole('dialog', { name: 'Add a job you found' });
    expect(dialog).toHaveAccessibleDescription(/Added by you/);
    const site = within(dialog).getByRole('combobox', { name: 'Where did you find it?' });
    expect(site).toHaveValue('linkedin');
    const link = within(dialog).getByRole('textbox', { name: /Link to the job/ });
    const title = within(dialog).getByRole('textbox', { name: /Job title/ });
    const company = within(dialog).getByRole('textbox', { name: /Company/ });

    // Required fields: nothing is sent, the first missing field gets the focus.
    await user.click(within(dialog).getByRole('button', { name: 'Add job' }));
    expect(link).toBeInvalid();
    expect(link).toHaveAccessibleDescription(/Paste the link of the job page/);
    expect(title).toHaveAccessibleDescription(/Type the job title/);
    expect(company).toHaveAccessibleDescription(/Type the company name/);
    expect(link).toHaveFocus();
    expect(server.calls('POST', /^\/v1\/jobs\/manual$/)).toHaveLength(0);

    await user.selectOptions(site, 'Indeed');
    await user.type(link, 'https://www.indeed.com/viewjob?jk=abc123');
    await user.type(title, 'Payments Engineer');
    await user.type(company, 'Cedar Pay');
    await user.type(within(dialog).getByRole('textbox', { name: 'Location' }), 'Remote');
    await user.type(within(dialog).getByRole('textbox', { name: 'Description' }), 'Own the ledger.');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'How do you apply?' }),
      'Easy apply (I apply on that site)',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add job' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const post = server.calls('POST', /^\/v1\/jobs\/manual$/)[0];
    expect(post?.body).toEqual({
      url: 'https://www.indeed.com/viewjob?jk=abc123',
      title: 'Payments Engineer',
      company: 'Cedar Pay',
      portal: 'indeed',
      locationText: 'Remote',
      descriptionText: 'Own the ledger.',
      routeLabel: 'native',
    });
    expect(post?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.getByText('Added “Payments Engineer” at Cedar Pay')).toBeInTheDocument();
    await waitFor(() =>
      expect(liveRegion()).toHaveTextContent('Added Payments Engineer at Cedar Pay as your own entry'),
    );

    await user.click(screen.getByRole('button', { name: 'View job' }));
    const detail = await screen.findByRole('region', { name: 'Job details' });
    // The note has done its job once the job is open.
    expect(screen.queryByText('Added “Payments Engineer” at Cedar Pay')).toBeNull();
    expect(within(detail).getByText('Added by you')).toBeInTheDocument();
    expect(detail).toHaveTextContent('We know this from your own note');
    expect(within(detail).getByText('Manual entries are never submitted automatically')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Save: Payments Engineer' })).toBeEnabled();
  });

  it('leaves "not sure" out of the request and shows the link problem from the server at the link', async () => {
    const user = userEvent.setup();
    server.on('POST /v1/jobs/manual', () =>
      apiError(
        422,
        'url_rejected',
        'This link cannot be used: only https links to public sites are accepted.',
        {
          details: { reason: 'scheme_not_allowed' },
        },
      ),
    );
    renderScreen();
    await user.click(await screen.findByRole('button', { name: 'Add a job you found there' }));
    const dialog = await screen.findByRole('dialog');
    const link = within(dialog).getByRole('textbox', { name: /Link to the job/ });

    await user.type(link, 'ftp://jobs.example.org/1');
    await user.type(within(dialog).getByRole('textbox', { name: /Job title/ }), 'Engineer');
    await user.type(within(dialog).getByRole('textbox', { name: /Company/ }), 'Cedar Pay');
    await user.click(within(dialog).getByRole('button', { name: 'Add job' }));

    await waitFor(() =>
      expect(link).toHaveAccessibleDescription(
        /This link cannot be used: only https links to public sites are accepted\. \(scheme_not_allowed\)/,
      ),
    );
    expect(link).toBeInvalid();
    expect(link).toHaveFocus();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const first = server.calls('POST', /^\/v1\/jobs\/manual$/)[0];
    expect(first?.body).toEqual({
      url: 'ftp://jobs.example.org/1',
      title: 'Engineer',
      company: 'Cedar Pay',
      portal: 'linkedin',
    });

    // The same content again is the same operation; edited content is a new one.
    await user.click(within(dialog).getByRole('button', { name: 'Add job' }));
    await waitFor(() => expect(server.calls('POST', /^\/v1\/jobs\/manual$/)).toHaveLength(2));
    await user.type(link, '2');
    expect(link).toBeValid();
    await user.click(within(dialog).getByRole('button', { name: 'Add job' }));
    await waitFor(() => expect(server.calls('POST', /^\/v1\/jobs\/manual$/)).toHaveLength(3));
    const keys = server
      .calls('POST', /^\/v1\/jobs\/manual$/)
      .map((request) => request.headers.get('Idempotency-Key'));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);

    // Escape closes the dialog without adding anything.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/^Added “/)).toBeNull();
  });

  it('maps server validation issues to their fields and anything else to one message', () => {
    const invalid = new ApiError({
      code: 'validation_failed',
      message: 'The request is not valid.',
      status: 400,
      kind: 'api',
      details: {
        issues: [
          { path: 'body.title', code: 'too_big', message: 'Use at most 300 characters.' },
          { path: 'company', code: 'too_small', message: 'Type the company name.' },
        ],
      },
    });
    expect(importErrors(invalid)).toEqual({
      fields: { title: 'Use at most 300 characters.', company: 'Type the company name.' },
      general: null,
    });
    const other = new ApiError({ code: 'rate_limited', message: 'Slow down.', status: 429, kind: 'api' });
    expect(importErrors(other)).toEqual({ fields: {}, general: 'Slow down.' });
    expect(importErrors(new Error('boom')).general).toBe('Something went wrong. Please try again.');
  });

  it('shows the server message when the job sites cannot be loaded', async () => {
    server.on('GET /v1/portals', () => apiError(500, 'internal_error', 'Portals are unavailable.'));
    renderScreen();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The portals could not be loaded');
    expect(alert).toHaveTextContent('Portals are unavailable.');
    expect(screen.queryByRole('button', { name: 'Add a job you found there' })).toBeNull();
  });
});

describe('Jobs: job lists, sites only, offline', () => {
  it('lists every job list in Filters with how fresh it is and its error', async () => {
    server.state.boards = [
      board(),
      board({
        id: IDS.boardB,
        provider: 'lever',
        companyName: 'Blue Harbor',
        enabled: false,
        postingCount: 7,
        coverage: {
          state: 'failed',
          lastSuccessAt: '2026-12-04T08:00:00.000Z',
          errorCode: 'provider_unavailable',
        },
      }),
      board({
        id: '1d1b6c1e-7f0a-4b1e-8a55-2f1f0c2d3a03',
        companyName: 'Cedar Pay',
        postingCount: 0,
        coverage: { state: 'never', lastSuccessAt: null, errorCode: null },
      }),
      board({
        id: '1d1b6c1e-7f0a-4b1e-8a55-2f1f0c2d3a04',
        companyName: 'Dune Mobility',
        isFixture: true,
        coverage: { state: 'stale', lastSuccessAt: '2026-12-01T08:00:00.000Z', errorCode: null },
      }),
    ];
    renderScreen();

    const items = within(await screen.findByRole('list', { name: 'Job sources' })).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    const [fresh, failed, never, stale] = items as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    expect(fresh).toHaveTextContent('Northwind Labs');
    expect(fresh).toHaveTextContent('42 jobs · updated');
    // No hosting-service names: they mean nothing to a job seeker.
    expect(fresh).not.toHaveTextContent('Greenhouse');
    expect(within(fresh).getByText('Up to date')).toBeInTheDocument();
    expect(fresh).toHaveTextContent(/· updated \S/);
    expect(within(fresh).getByTitle(/Dec 6, 2026/)).toBeInTheDocument();
    expect(fresh).not.toHaveTextContent('Error');

    expect(within(failed).getByText('Not working')).toBeInTheDocument();
    expect(within(failed).getByText('Switched off')).toBeInTheDocument();
    expect(failed).toHaveTextContent('7 jobs · updated');
    // Plain words on screen; the code stays in a tooltip for support.
    expect(failed).not.toHaveTextContent('provider_unavailable');
    expect(within(failed).getByTitle('Code: provider_unavailable')).toHaveTextContent(
      'The last check did not work.',
    );
    expect(within(failed).getByTitle(/Dec 4, 2026/)).toBeInTheDocument();

    expect(within(never).getByText('Not checked yet')).toBeInTheDocument();
    expect(never).toHaveTextContent('0 jobs · never updated');
    expect(within(stale).getByText('A bit old')).toBeInTheDocument();
    expect(within(stale).getByText('Practice data')).toBeInTheDocument();
  });

  it('warns about failed job lists before a search, in one small line', async () => {
    renderScreen();

    const line = (await screen.findByText(/Some job lists could not be updated/)).closest('[role="status"]');
    expect(line).toHaveTextContent(
      'Some job lists could not be updated: Blue Harbor. A few jobs may be missing.',
    );
    expect(line).toHaveClass('jaa-fj-warn-line');
  });

  it('sites only: explains it kindly, shows the sites first and offers adding a job by hand', async () => {
    server.state.boards = [board({ enabled: false })];
    renderScreen();

    expect(await screen.findByRole('heading', { name: 'No job list to search yet' })).toBeInTheDocument();
    expect(screen.getByText('Use the big job sites below. Add the jobs you like here.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Search on LinkedIn' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Add a job you found there' })).toBeEnabled();
    // The sites come before the search card.
    const sites = screen.getByRole('list', { name: 'Job portals' });
    const start = await findJobsButton();
    expect(sites.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(start).toBeDisabled();
    expect(start).toHaveAccessibleDescription('No job list is open to you yet. Use the job sites below.');
    expect(screen.queryByRole('heading', { name: 'No search yet' })).toBeNull();
  });

  it('sites only also when the server lists no job list at all', async () => {
    server.state.boards = [];
    renderScreen();
    expect(await screen.findByRole('heading', { name: 'No job list to search yet' })).toBeInTheDocument();
    expect(screen.getByText('No employer job list is open to you yet.')).toBeInTheDocument();
  });

  it('offline: keeps the loaded data readable and disables everything that writes', async () => {
    withResults(
      [result({ probableDuplicateOf: job({ id: IDS.job3, title: 'Sr. Backend Engineer' }) })],
      'Y3Vyc29yMg',
    );
    renderScreen({ online: false });

    const article = await card();
    expect(article).toHaveTextContent('Great match 83%');
    const start = screen.getByRole('button', { name: 'Find jobs' });
    expect(start).toBeDisabled();
    expect(start).toHaveAccessibleDescription(/You are offline/);
    for (const name of ['Save', 'Apply']) {
      const button = within(article).getByRole('button', { name: `${name}: Senior Backend Engineer` });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(/You are offline/);
    }
    expect(within(article).getByRole('button', { name: 'Same job: merge' })).toBeDisabled();
    expect(within(article).getByRole('button', { name: 'Not the same' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeDisabled();
    expect(await screen.findByRole('button', { name: 'Add a job you found there' })).toBeDisabled();
    // Opening a site writes nothing, so it stays available.
    expect(screen.getByRole('button', { name: 'Search on LinkedIn' })).toBeEnabled();
    expect(server.api.requests.every((request) => request.method === 'GET')).toBe(true);
  });
});

describe('Jobs: answers of the wrong shape', () => {
  it('shows error states with a retry instead of crashing when every route answers something else', async () => {
    withResults();
    server.api.setHandler(() => json(200, { user: { id: 'x' }, onboarding: {} }));
    renderScreen();

    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(4));
    const alerts = screen.getAllByRole('alert');
    expect(alerts.map((alert) => within(alert).getByRole('heading').textContent).sort()).toEqual([
      'The portals could not be loaded',
      'The sources could not be loaded',
      'Your last search could not be loaded',
      'Your search settings could not be loaded',
    ]);
    for (const alert of alerts) {
      expect(alert).toHaveTextContent('The server sent an answer this version does not understand.');
    }
  });

  it('treats a result page of the wrong shape as a failed load', async () => {
    withResults();
    server.on('GET /v1/searches/([^/]+)/results', () =>
      json(200, { items: [{ job: null }], nextCursor: null }),
    );
    renderScreen();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The results could not be loaded');
    expect(alert).toHaveTextContent('The server sent an answer this version does not understand.');
    server.state.overrides.clear();
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await card()).toBeInTheDocument();
  });
});

describe('Review Queue hand-over', () => {
  it('hands an application id over once and tells a mounted listener', () => {
    const heard: string[] = [];
    const stop = onQueueFocusRequest((id) => heard.push(id));
    expect(takeQueueFocus()).toBeNull();

    requestQueueFocus(IDS.app1);
    expect(heard).toEqual([IDS.app1]);
    expect(peekQueueFocus()).toBe(IDS.app1);
    expect(takeQueueFocus()).toBe(IDS.app1);
    expect(takeQueueFocus()).toBeNull();

    stop();
    requestQueueFocus(IDS.app1);
    expect(heard).toHaveLength(1);
    expect(takeQueueFocus()).toBe(IDS.app1);
  });
});

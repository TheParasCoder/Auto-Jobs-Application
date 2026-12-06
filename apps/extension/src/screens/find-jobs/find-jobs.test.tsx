// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installChromeMock, type ChromeMock } from '../../../test/chrome-mock';
import { apiError, json, tokens } from '../../../test/fake-api';
import { ApiError } from '../../lib/api-client';
import { writeSession } from '../../lib/session-store';
import { clearQueryCache } from '../../state/query';
import { FindJobsHeaderCounters } from '.';
import { importErrors } from './ManualImportDialog';
import { onQueueFocusRequest, peekQueueFocus, requestQueueFocus, takeQueueFocus } from './queue-handoff';
import {
  application,
  autoPreview,
  board,
  counters,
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

const openTab = async (name: string): Promise<void> => {
  await userEvent.click(await screen.findByRole('tab', { name }));
};

describe('Find Jobs: search settings and counters', () => {
  it('shows loading states first, then the saved titles, locations and filter, and no search yet', async () => {
    renderScreen();
    expect(screen.getByText('Loading your search settings…')).toBeInTheDocument();
    expect(screen.getByText('Loading counters…')).toBeInTheDocument();

    const titles = await screen.findByRole('list', { name: 'Job titles for this search' });
    expect(
      within(titles)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Backend Engineer×', 'Platform Engineer×']);
    expect(screen.getAllByText('From your preferences.')).toHaveLength(2);
    expect(
      within(screen.getByRole('list', { name: 'Locations for this search' })).getByText(
        'Dubai, United Arab Emirates (AE)',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'All application types' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Easy / on-site only' })).not.toBeChecked();
    // The filter is explained in plain language.
    expect(screen.getByRole('group', { name: 'Application types' })).toHaveAccessibleDescription(
      /stays on the site where the job is listed.*never means the assistant may apply for you/,
    );
    expect(await screen.findByRole('heading', { name: 'No search yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Search' })).toBeEnabled();
    // No search: nothing asks for results.
    expect(server.calls('GET', /\/results$/)).toHaveLength(0);
  });

  it('uses the CV suggestions when the preferences name no titles, and says so', async () => {
    server.state.preferences = preferences({ targetTitles: [], routeFilter: 'easy_onsite' });
    renderScreen();

    const titles = await screen.findByRole('list', { name: 'Job titles for this search' });
    expect(within(titles).getByText('Software Engineer')).toBeInTheDocument();
    expect(
      screen.getByText('Suggested from your CV, because your preferences name no titles.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Easy / on-site only' })).toBeChecked();
  });

  it('shows the counters of the search and of the applications as two separate groups', async () => {
    withResults();
    renderScreen();

    const search = await screen.findByRole('group', { name: 'This search' });
    const pairs = (group: HTMLElement): string[] =>
      within(group)
        .getAllByRole('term')
        .map((term) => `${term.textContent}=${term.nextElementSibling?.textContent}`);
    expect(pairs(search)).toEqual([
      'Postings found=14',
      'Unique matches=9',
      'Ready=4',
      'Needs review=3',
      'Excluded=2',
    ]);
    expect(search).toHaveTextContent('Unique matches = ready + needs review + excluded');
    expect(pairs(screen.getByRole('group', { name: 'Your applications' }))).toEqual([
      'Ready=1',
      'Needs review=5',
      'In progress=0',
      'Confirmed submitted=6',
      'Manually reported=7',
    ]);
    // The counters belong to the run that is shown.
    await waitFor(() =>
      expect(
        server
          .calls('GET', /^\/v1\/counters$/)
          .some((request) => request.url.searchParams.get('runId') === IDS.run),
      ).toBe(true),
    );
  });

  it('says that there are no job counts before the first search', async () => {
    server.state.counters = counters({ search: null });
    renderScreen();
    expect(await screen.findByText(/No search has been run yet/)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'This search' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Your applications' })).toBeInTheDocument();
  });

  it('shows the server message when the search settings cannot be loaded, with a retry', async () => {
    server.on('GET /v1/preferences', () => apiError(503, 'service_unavailable', 'Preferences are resting.'));
    renderScreen();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your search settings could not be loaded');
    expect(alert).toHaveTextContent('Preferences are resting.');
    expect(screen.queryByRole('button', { name: 'Start Search' })).toBeNull();

    server.state.overrides.delete('GET /v1/preferences');
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Start Search' })).toBeInTheDocument();
  });

  it('edits titles and locations with the keyboard: Enter adds, Remove returns focus, duplicates are refused', async () => {
    const user = userEvent.setup();
    renderScreen();
    const input = await screen.findByRole('textbox', { name: 'Add a job title' });

    await user.type(input, 'Site Reliability Engineer{Enter}');
    const titles = screen.getByRole('list', { name: 'Job titles for this search' });
    expect(within(titles).getByText('Site Reliability Engineer')).toBeInTheDocument();
    expect(input).toHaveValue('');
    expect(
      screen.getByText('Changed for this search only. Your saved preferences stay as they are.'),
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

    const country = screen.getByRole('textbox', { name: 'Country code' });
    await user.type(country, 'zz{Enter}');
    expect(country).toHaveAccessibleDescription(/not a known two-letter country code/);
    await user.clear(country);
    await user.type(country, 'in');
    expect(country).toHaveAccessibleDescription(/India/);
    await user.type(screen.getByRole('textbox', { name: 'City (optional)' }), 'Pune{Enter}');
    expect(
      within(screen.getByRole('list', { name: 'Locations for this search' })).getByText('Pune, India (IN)'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reset to my preferences' }));
    expect(
      within(screen.getByRole('list', { name: 'Job titles for this search' })).getByText('Platform Engineer'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Pune, India (IN)')).toBeNull();
  });
});

describe('Find Jobs: starting a search', () => {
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

    await userEvent.click(await screen.findByRole('button', { name: 'Start Search' }));

    const started = server.calls('POST', /^\/v1\/searches$/);
    expect(started).toHaveLength(1);
    // Nothing was edited: only the filter is sent, the server uses the saved titles and locations.
    expect(started[0]?.body).toEqual({ routeFilter: 'all' });
    expect(started[0]?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);

    expect(await screen.findByText(/Search (queued|running)\./)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Search progress' })).toBeInTheDocument();
    const startButton = screen.getByRole('button', { name: 'Start Search' });
    expect(startButton).toBeDisabled();
    expect(startButton).toHaveAccessibleDescription('A search is already running.');
    expect(server.calls('GET', /\/results$/)).toHaveLength(0);

    // The next poll finds the run finished.
    expect(
      await screen.findByRole('article', { name: /Senior Backend Engineer/ }, { timeout: 8000 }),
    ).toBeInTheDocument();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start Search' })).toBeEnabled();
    await waitFor(() => expect(liveRegion()).toHaveTextContent('Search finished: 9 unique matches'));
    expect(server.calls('GET', /\/results$/)[0]?.url.pathname).toBe(`/v1/searches/${IDS.run2}/results`);
    await waitFor(async () =>
      expect(await mock.api.storage.local.get('jaa.prefs')).toMatchObject({
        'jaa.prefs': { lastSearchRunId: IDS.run2 },
      }),
    );
  }, 15_000);

  it('sends edited titles, locations and the chosen filter as overrides for this run', async () => {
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
    await user.click(screen.getByRole('button', { name: 'Remove Dubai, United Arab Emirates (AE)' }));
    await user.click(screen.getByRole('radio', { name: 'Easy / on-site only' }));
    await user.click(screen.getByRole('button', { name: 'Start Search' }));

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

    await userEvent.click(await screen.findByRole('button', { name: 'Start Search' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The search did not start');
    expect(alert).toHaveTextContent('Could not reach the server');

    server.on('POST /v1/searches', () =>
      apiError(409, 'onboarding_incomplete', 'Approve your profile and finish Preferences first.'),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Start Search' }));
    expect(await screen.findByText('Approve your profile and finish Preferences first.')).toBeInTheDocument();

    const posts = server.calls('POST', /^\/v1\/searches$/);
    expect(posts).toHaveLength(2);
    expect(posts[1]?.headers.get('Idempotency-Key')).toBe(posts[0]?.headers.get('Idempotency-Key'));
  });

  it('names the sources that failed when a search finished only partly', async () => {
    server.state.latestRun = searchRun({
      status: 'partial',
      coverage: [
        { boardId: IDS.boardA, state: 'fresh', lastSuccessAt: '2026-12-06T08:00:00.000Z', errorCode: null },
        { boardId: IDS.boardB, state: 'failed', lastSuccessAt: null, errorCode: 'provider_unavailable' },
      ],
    });
    server.state.pages.set('', { items: [result()], nextCursor: null });
    renderScreen();

    const banner = (await screen.findByText('Some sources were missing from this search')).closest(
      '[role="status"]',
    );
    expect(banner).toHaveTextContent('Could not be read: Blue Harbor.');
    expect(banner).not.toHaveTextContent('Northwind Labs');
    expect(screen.getByText(/Search finished with some sources missing/)).toBeInTheDocument();
    // Partial results are still listed.
    expect(await card()).toBeInTheDocument();

    await userEvent.click(within(banner as HTMLElement).getByRole('button', { name: 'See all sources' }));
    expect(screen.getByRole('tab', { name: 'Sources' })).toHaveAttribute('aria-selected', 'true');
  });

  it('shows a failed search as a problem with its reason code and no results', async () => {
    server.state.latestRun = searchRun({ status: 'failed', errorCode: 'source_unavailable', counts: ZERO });
    renderScreen();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The search failed');
    expect(alert).toHaveTextContent('source_unavailable');
    expect(screen.queryByRole('heading', { name: 'Results' })).toBeNull();
    expect(server.calls('GET', /\/results$/)).toHaveLength(0);
  });
});

describe('Find Jobs: results', () => {
  it('shows score, evidence coverage, reasons, missing requirements, deal breakers, route origin and source label', async () => {
    withResults([
      result(),
      result({
        job: job({
          id: IDS.job2,
          title: 'Data Engineer',
          company: 'Blue Harbor',
          compensation: null,
          status: 'stale',
          sourceKind: 'manual',
          route: { type: 'native', evidence: { source: 'user_label', detail: 'you marked it Easy Apply' } },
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
    expect(first).toHaveTextContent('Northwind Labs · Dubai, UAE · Hybrid');
    expect(first).toHaveTextContent(/Pay stated: AED\s25,000 – AED\s32,000 per month/);
    expect(first).toHaveTextContent('82.5 out of 100');
    expect(first).toHaveTextContent('70%');
    expect(within(first).getByText('Ready')).toBeInTheDocument();
    expect(within(first).getByText('Feed')).toBeInTheDocument();
    expect(within(first).getByText('Easy / on-site')).toBeInTheDocument();
    expect(first).toHaveTextContent('Based on job feed data: apply link stays on the board host');
    expect(within(first).getByRole('heading', { name: 'Why it matches' })).toBeInTheDocument();
    expect(within(first).getByText('4 of 5 required skills are on your CV')).toBeInTheDocument();
    expect(within(first).getByRole('heading', { name: 'Missing requirements' })).toBeInTheDocument();
    expect(within(first).getByText('Kubernetes')).toBeInTheDocument();
    expect(within(first).queryByRole('heading', { name: 'Deal breakers' })).toBeNull();

    const second = await card(/Data Engineer/);
    expect(within(second).getByText('Excluded')).toBeInTheDocument();
    expect(within(second).getByText('Manual entry')).toBeInTheDocument();
    expect(second).toHaveTextContent('Based on your own label: you marked it Easy Apply');
    expect(within(second).getByText('Posting may be out of date')).toBeInTheDocument();
    expect(within(second).getByText('3 postings, counted once')).toBeInTheDocument();
    expect(within(second).getByRole('heading', { name: 'Deal breakers' })).toBeInTheDocument();
    expect(within(second).getByText('Company is on your exclude list')).toBeInTheDocument();
    expect(second).toHaveTextContent('41.0 out of 100');

    const query = server.calls('GET', /\/results$/)[0]?.url.searchParams;
    expect(query?.get('route')).toBe('all');
    expect(query?.get('limit')).toBe('20');
    expect(query?.has('classification')).toBe(false);
    expect(query?.has('cursor')).toBe(false);
  });

  it('applies the route filter and the group filter on the server', async () => {
    const user = userEvent.setup();
    withResults();
    renderScreen();
    await card();

    await user.click(screen.getByRole('radio', { name: 'Easy / on-site only' }));
    await waitFor(() =>
      expect(
        server
          .calls('GET', /\/results$/)
          .at(-1)
          ?.url.searchParams.get('route'),
      ).toBe('easy_onsite'),
    );

    await user.selectOptions(screen.getByRole('combobox', { name: 'Show' }), 'Needs review');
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
  });

  it('moves the route filter with the arrow keys', async () => {
    const user = userEvent.setup();
    renderScreen();
    const all = await screen.findByRole('radio', { name: 'All application types' });
    all.focus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('radio', { name: 'Easy / on-site only' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Easy / on-site only' })).toHaveFocus();
  });

  it('explains an empty result and points at the filter that hides jobs', async () => {
    server.state.preferences = preferences({ routeFilter: 'easy_onsite' });
    withResults([]);
    renderScreen();
    expect(await screen.findByRole('heading', { name: 'No jobs to show' })).toBeInTheDocument();
    expect(screen.getByText(/Choose “All application types” to see the others/)).toBeInTheDocument();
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

describe('Find Jobs: actions on a job', () => {
  it('Save creates the application once and shows its status', async () => {
    withResults();
    server.on('POST /v1/applications', () => json(200, application()));
    renderScreen();
    const article = await card();
    const countersBefore = server.calls('GET', /^\/v1\/counters$/).length;

    await userEvent.click(within(article).getByRole('button', { name: 'Save: Senior Backend Engineer' }));

    const saved = await within(article).findByRole('button', { name: 'Saved: Senior Backend Engineer' });
    expect(saved).toBeDisabled();
    const posts = server.calls('POST', /^\/v1\/applications$/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ jobId: IDS.job1 });
    expect(posts[0]?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(article).toHaveTextContent('Your application: Saved');
    await waitFor(() => expect(liveRegion()).toHaveTextContent('Saved Senior Backend Engineer'));
    // The application counters are loaded again.
    await waitFor(() =>
      expect(server.calls('GET', /^\/v1\/counters$/).length).toBeGreaterThan(countersBefore),
    );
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

  it('Manual Apply creates the application when needed and hands it to the Review Queue', async () => {
    withResults();
    server.on('POST /v1/applications', () => json(200, application()));
    const { navigate } = renderScreen();
    const article = await card();

    await userEvent.click(
      within(article).getByRole('button', { name: 'Manual Apply: Senior Backend Engineer' }),
    );

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('review-queue'));
    expect(server.calls('POST', /^\/v1\/applications$/)[0]?.body).toEqual({ jobId: IDS.job1 });
    expect(peekQueueFocus()).toBe(IDS.app1);
    expect(takeQueueFocus()).toBe(IDS.app1);
    expect(takeQueueFocus()).toBeNull();
  });

  it('Manual Apply reuses an existing application without creating one', async () => {
    withResults([result({ application: { id: IDS.app1, status: 'needs_review' } })]);
    const { navigate } = renderScreen();
    const article = await card();
    expect(article).toHaveTextContent('Your application: Needs your review');
    expect(within(article).getByRole('button', { name: 'Saved: Senior Backend Engineer' })).toBeDisabled();

    await userEvent.click(
      within(article).getByRole('button', { name: 'Manual Apply: Senior Backend Engineer' }),
    );

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('review-queue'));
    expect(server.calls('POST', /^\/v1\/applications$/)).toHaveLength(0);
    expect(takeQueueFocus()).toBe(IDS.app1);
  });

  it('disables Add to Auto Apply with the reasons the server gave', async () => {
    withResults();
    renderScreen();
    const article = await card();

    const auto = within(article).getByRole('button', { name: 'Add to Auto Apply: Senior Backend Engineer' });
    expect(auto).toBeDisabled();
    expect(auto).toHaveAccessibleDescription(
      /Auto Apply is not available for this job:.*No submit permission for this employer/,
    );
    expect(within(article).getByText('No submit permission for this employer')).toBeVisible();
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
      await within(article).findByText(/On the Auto Apply list\. Nothing is sent until you review/),
    ).toBeInTheDocument();
    expect(server.calls('POST', /^\/v1\/applications$/)[0]?.body).toEqual({ jobId: IDS.job1 });
    expect(server.calls('POST', /\/draft$/)[0]?.url.pathname).toBe(`/v1/applications/${IDS.app1}/draft`);
    expect(server.calls('POST', /^\/v1\/auto-runs\/preview$/)[0]?.body).toEqual({
      applicationIds: [IDS.app1],
    });
    // No run is started from here.
    expect(server.calls('POST', /^\/v1\/auto-runs$/)).toHaveLength(0);
    expect(article).toHaveTextContent('Your application: Ready to apply');
    expect(
      within(article).getByRole('button', { name: 'Add to Auto Apply: Senior Backend Engineer' }),
    ).toBeDisabled();

    await userEvent.click(within(article).getByRole('button', { name: 'Open Review Queue' }));
    expect(navigate).toHaveBeenCalledWith('review-queue');
    expect(peekQueueFocus()).toBeNull();
  });

  it('shows the blockers of the preview when the server says the application is not eligible', async () => {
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
    expect(
      within(article).getByRole('button', { name: 'Add to Auto Apply: Senior Backend Engineer' }),
    ).toBeDisabled();
    // A draft exists already: it is not prepared again.
    expect(server.calls('POST', /\/draft$/)).toHaveLength(0);
    expect(within(article).queryByText(/On the Auto Apply list/)).toBeNull();
  });

  it('disables every action on an expired posting and says why', async () => {
    withResults([
      result({ job: job({ status: 'expired' }), match: match({ autoEligible: true, autoBlockers: [] }) }),
    ]);
    renderScreen();
    const article = await card();

    for (const name of ['Save', 'Manual Apply', 'Add to Auto Apply']) {
      const button = within(article).getByRole('button', { name: `${name}: Senior Backend Engineer` });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(/This posting has expired/);
    }
    expect(within(article).getByText('Posting expired')).toBeInTheDocument();
  });

  it('asks about a probable duplicate: merge removes the job (with undo), "not the same" keeps it', async () => {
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
    expect(prompt).toHaveTextContent('same job as “Sr. Backend Engineer” at Northwind Labs (Dubai)');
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

describe('Find Jobs: job details', () => {
  const openDetails = async (): Promise<HTMLElement> => {
    renderScreen();
    await userEvent.click(within(await card()).getByRole('button', { name: /open job details/ }));
    return screen.findByRole('region', { name: 'Job details' });
  };
  const APPLY_URL = 'https://boards.greenhouse.io/northwind/jobs/4012345/apply';

  it('offers the application page of an open posting', async () => {
    withResults();
    server.state.jobs.set(IDS.job1, jobDetail({ applyUrl: APPLY_URL }));
    const detail = await openDetails();

    expect(
      await within(detail).findByRole('link', { name: /Open the application page/ }),
    ).toBeInTheDocument();
  });

  it('does not offer the application page of an expired posting, but still shows the posting', async () => {
    withResults();
    server.state.jobs.set(
      IDS.job1,
      jobDetail({ status: 'expired', expiredAt: '2026-12-01T00:00:00.000Z', applyUrl: APPLY_URL }),
    );
    const detail = await openDetails();

    expect(await within(detail).findByText('This posting has expired')).toBeInTheDocument();
    expect(within(detail).getByRole('link', { name: /Open the posting/ })).toBeInTheDocument();
    expect(within(detail).queryByRole('link', { name: /Open the application page/ })).toBeNull();
    expect(within(detail).getByText(/its application page is not offered/)).toBeInTheDocument();
  });

  it('opens the job, shows its text as plain text, and returns focus to the result on Back', async () => {
    withResults();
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
    expect(detail).toHaveTextContent('82.5 out of 100');
    expect(
      within(detail).getByRole('link', { name: /Open the posting\s*\(boards\.greenhouse\.io\)/ }),
    ).toBeInTheDocument();
    expect(within(detail).getByRole('link', { name: /Greenhouse/ })).toBeInTheDocument();
    expect(
      within(detail).getByRole('button', { name: 'Add to Auto Apply: Senior Backend Engineer' }),
    ).toHaveAccessibleDescription(/No submit permission for this employer/);
    // The list is hidden while the job is open.
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByRole('tablist', { name: 'Find Jobs sections' })).toBeNull();

    await userEvent.click(within(detail).getByRole('button', { name: /Back to results/ }));
    expect(screen.queryByRole('region', { name: 'Job details' })).toBeNull();
    await waitFor(() =>
      expect(
        within(screen.getByRole('article')).getByRole('button', { name: /open job details/ }),
      ).toHaveFocus(),
    );
  });

  it('saves the candidate route label and shows the route before the label', async () => {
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
    await userEvent.click(within(await card()).getByRole('button', { name: /open job details/ }));
    const detail = await screen.findByRole('region', { name: 'Job details' });
    const how = await within(detail).findByRole('region', { name: 'How to apply' });
    expect(how).toHaveTextContent('Application type unknown');
    expect(how).toHaveTextContent('Based on no evidence');

    const select = within(how).getByRole('combobox', { name: 'Your label: how do you apply?' });
    expect(select).toHaveAccessibleDescription(/never allows automatic submission/);
    await userEvent.selectOptions(select, 'Easy Apply (I apply on the site that lists it)');

    await waitFor(() => expect(how).toHaveTextContent('Based on your own label: your label'));
    const put = server.calls('PUT', /route-label$/)[0];
    expect(put?.url.pathname).toBe(`/v1/jobs/${IDS.job1}/route-label`);
    expect(put?.body).toEqual({ label: 'native' });
    expect(how).toHaveTextContent(/Without your label: !?Application type unknown/);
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

describe('Find Jobs: portals and manual import', () => {
  it('shows four portal cards with instructions and opens a portal only on click', async () => {
    renderScreen();
    await openTab('Portals');

    const list = await screen.findByRole('list', { name: 'Job portals' });
    const cards = within(list).getAllByRole('article');
    expect(cards.map((item) => within(item).getByRole('heading').textContent)).toEqual([
      'LinkedIn',
      'Indeed',
      'Naukri',
      'Naukrigulf',
    ]);
    const linkedin = within(list).getByRole('article', { name: 'LinkedIn' });
    expect(
      within(within(linkedin).getByRole('list', { name: 'How to use LinkedIn' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Sign in on the portal yourself.',
      'Search for your title.',
      'Copy the link of a job you like.',
    ]);
    expect(linkedin).toHaveTextContent('Opened for you only. Nothing is read or sent on this site.');
    expect(mock.api.tabs.create).not.toHaveBeenCalled();

    const open = within(linkedin).getByRole('button', { name: 'Open portal: LinkedIn' });
    // The destination is visible before the click.
    expect(open).toHaveAccessibleDescription('Opens www.linkedin.com in a new tab.');
    await userEvent.click(open);
    await waitFor(() =>
      expect(mock.api.tabs.create).toHaveBeenCalledWith({
        url: 'https://www.linkedin.com/jobs/',
        active: true,
      }),
    );

    await userEvent.click(
      within(linkedin).getByRole('button', { name: 'Open a search for your title: LinkedIn' }),
    );
    await waitFor(() => expect(mock.api.tabs.create).toHaveBeenCalledTimes(2));
    expect(mock.api.tabs.create.mock.calls[1]?.[0].url).toBe(
      'https://www.linkedin.com/jobs/search/?keywords=Backend%20Engineer',
    );
    // A portal without a ready-made search has no such button.
    expect(
      within(within(list).getByRole('article', { name: 'Indeed' })).queryByRole('button', {
        name: /Open a search/,
      }),
    ).toBeNull();
  });

  it('refuses to open a portal link that does not pass the safety check', async () => {
    server.state.portals = [portal({ homeUrl: 'javascript:alert(1)', searchUrl: null })];
    renderScreen();
    await openTab('Portals');

    const open = await screen.findByRole('button', { name: 'Open portal: LinkedIn' });
    expect(open).toBeDisabled();
    expect(open).toHaveAccessibleDescription(/did not pass the safety check/);
    expect(mock.api.tabs.create).not.toHaveBeenCalled();
  });

  it('adds a job from a portal: validates, sends the form, then offers the job view', async () => {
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
    await openTab('Portals');
    await user.click(await screen.findByRole('button', { name: 'Add a job from this portal: Indeed' }));

    const dialog = await screen.findByRole('dialog', { name: 'Add a job from Indeed' });
    expect(dialog).toHaveAccessibleDescription(/Manual entry/);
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

    await user.type(link, 'https://www.indeed.com/viewjob?jk=abc123');
    await user.type(title, 'Payments Engineer');
    await user.type(company, 'Cedar Pay');
    await user.type(within(dialog).getByRole('textbox', { name: 'Location' }), 'Remote');
    await user.type(within(dialog).getByRole('textbox', { name: 'Description' }), 'Own the ledger.');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'How do you apply?' }),
      'Easy Apply (I apply on this portal)',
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
      expect(liveRegion()).toHaveTextContent('Added Payments Engineer at Cedar Pay as a manual entry'),
    );

    await user.click(screen.getByRole('button', { name: 'View job' }));
    const detail = await screen.findByRole('region', { name: 'Job details' });
    expect(within(detail).getByText('Manual entry')).toBeInTheDocument();
    expect(detail).toHaveTextContent('Based on your own label');
    expect(within(detail).getByText('Manual entries are never submitted automatically')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Save: Payments Engineer' })).toBeEnabled();
  });

  it('leaves "not sure" out of the request and shows the URL rejection reason from the server at the link', async () => {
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
    await openTab('Portals');
    await user.click(await screen.findByRole('button', { name: 'Add a job from this portal: LinkedIn' }));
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

  it('shows the server message when the portals cannot be loaded', async () => {
    server.on('GET /v1/portals', () => apiError(500, 'internal_error', 'Portals are unavailable.'));
    renderScreen();
    await openTab('Portals');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The portals could not be loaded');
    expect(alert).toHaveTextContent('Portals are unavailable.');
  });
});

describe('Find Jobs: sources, portal-only and offline', () => {
  it('lists every source with its coverage state, last update and error', async () => {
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
        coverage: { state: 'stale', lastSuccessAt: '2026-12-01T08:00:00.000Z', errorCode: null },
      }),
    ];
    renderScreen();
    await openTab('Sources');

    const items = within(await screen.findByRole('list', { name: 'Job sources' })).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    const [fresh, failed, never, stale] = items as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    expect(fresh).toHaveTextContent('Northwind Labs');
    expect(fresh).toHaveTextContent('Job board: Greenhouse');
    expect(within(fresh).getByText('Up to date')).toBeInTheDocument();
    expect(fresh).toHaveTextContent(/Last updated.*Dec 6, 2026/);
    expect(fresh).toHaveTextContent('Postings42');
    expect(fresh).not.toHaveTextContent('Last error');

    expect(within(failed).getByText('Update failed')).toBeInTheDocument();
    expect(within(failed).getByText('Switched off')).toBeInTheDocument();
    expect(failed).toHaveTextContent('Job board: Lever');
    expect(failed).toHaveTextContent(/Last error.*provider_unavailable/);
    expect(failed).toHaveTextContent(/Dec 4, 2026/);

    expect(within(never).getByText('Never updated')).toBeInTheDocument();
    expect(never).toHaveTextContent('Last updatedNever');
    expect(within(stale).getByText('Out of date')).toBeInTheDocument();
  });

  it('warns about failed sources before a search, and moves between sections with the arrow keys', async () => {
    const user = userEvent.setup();
    renderScreen();

    const banner = (await screen.findByText('Some sources could not be updated')).closest('[role="status"]');
    expect(banner).toHaveTextContent('Could not be read: Blue Harbor.');

    const searchTab = screen.getByRole('tab', { name: 'Search' });
    expect(searchTab).toHaveAttribute('aria-selected', 'true');
    searchTab.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Portals' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Portals' })).toHaveFocus();
    expect(await screen.findByRole('list', { name: 'Job portals' })).toBeInTheDocument();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Sources' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('list', { name: 'Job sources' })).toBeInTheDocument();
  });

  it('portal-only: explains that no source is switched on and offers the portals and manual import', async () => {
    server.state.boards = [board({ enabled: false })];
    renderScreen();

    expect(await screen.findByText('No job source is switched on')).toBeInTheDocument();
    expect(screen.getByText(/You can still use the big job portals/)).toBeInTheDocument();
    // The portals are what is shown first.
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Portals' })).toHaveAttribute('aria-selected', 'true'),
    );
    expect(await screen.findByRole('button', { name: 'Open portal: LinkedIn' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Add a job from this portal: LinkedIn' })).toBeEnabled();

    await openTab('Search');
    const start = await screen.findByRole('button', { name: 'Start Search' });
    expect(start).toBeDisabled();
    expect(start).toHaveAccessibleDescription('No job source is switched on, so there is nothing to search.');
    expect(screen.getByText(/There is no job source to search/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Go to the portals' }));
    expect(screen.getByRole('tab', { name: 'Portals' })).toHaveAttribute('aria-selected', 'true');
  });

  it('portal-only also when the server lists no source at all', async () => {
    server.state.boards = [];
    renderScreen();
    expect(await screen.findByText('No job source is switched on')).toBeInTheDocument();
    await openTab('Sources');
    expect(await screen.findByRole('heading', { name: 'No job sources' })).toBeInTheDocument();
  });

  it('offline: keeps the loaded data readable and disables everything that writes', async () => {
    withResults(
      [result({ probableDuplicateOf: job({ id: IDS.job3, title: 'Sr. Backend Engineer' }) })],
      'Y3Vyc29yMg',
    );
    renderScreen({ online: false });

    const article = await card();
    expect(article).toHaveTextContent('82.5 out of 100');
    const start = screen.getByRole('button', { name: 'Start Search' });
    expect(start).toBeDisabled();
    expect(start).toHaveAccessibleDescription(/You are offline/);
    for (const name of ['Save', 'Manual Apply', 'Add to Auto Apply']) {
      const button = within(article).getByRole('button', { name: `${name}: Senior Backend Engineer` });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(/You are offline/);
    }
    expect(within(article).getByRole('button', { name: 'Same job: merge' })).toBeDisabled();
    expect(within(article).getByRole('button', { name: 'Not the same' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeDisabled();

    await openTab('Portals');
    expect(
      await screen.findByRole('button', { name: 'Add a job from this portal: LinkedIn' }),
    ).toBeDisabled();
    // Opening a portal writes nothing, so it stays available.
    expect(screen.getByRole('button', { name: 'Open portal: LinkedIn' })).toBeEnabled();
    expect(server.api.requests.every((request) => request.method === 'GET')).toBe(true);
  });
});

describe('Find Jobs: guards and header counters', () => {
  it('does not start a search with an emptied title list', async () => {
    const user = userEvent.setup();
    server.state.preferences = preferences({ targetTitles: ['Backend Engineer'] });
    renderScreen();

    await user.click(await screen.findByRole('button', { name: 'Remove Backend Engineer' }));

    const start = screen.getByRole('button', { name: 'Start Search' });
    expect(start).toBeDisabled();
    expect(start).toHaveAccessibleDescription('Add at least one job title, or reset to your preferences.');
    await user.click(screen.getByRole('button', { name: 'Reset to my preferences' }));
    expect(screen.getByRole('button', { name: 'Start Search' })).toBeEnabled();
  });

  it('offers compact counters for the app header', async () => {
    render(<FindJobsHeaderCounters />);
    expect(await screen.findByText('Matches 9')).toBeInTheDocument();
    expect(screen.getByText('Ready 1')).toBeInTheDocument();
    expect(screen.getByText('Needs review 5')).toBeInTheDocument();
    expect(screen.getByText('In progress 0')).toBeInTheDocument();
    expect(screen.getByText('Submitted 6')).toBeInTheDocument();
    expect(screen.getByText('Manual 7')).toBeInTheDocument();
  });
});

describe('Find Jobs: answers of the wrong shape', () => {
  it('shows error states with a retry instead of crashing when every route answers something else', async () => {
    withResults();
    server.api.setHandler(() => json(200, { user: { id: 'x' }, onboarding: {} }));
    renderScreen();

    const alerts = await screen.findAllByRole('alert');
    expect(alerts.map((alert) => within(alert).getByRole('heading').textContent)).toEqual([
      'Your search settings could not be loaded',
      'Your last search could not be loaded',
    ]);
    for (const alert of alerts) {
      expect(alert).toHaveTextContent('The server sent an answer this version does not understand.');
    }
    expect(screen.getByText('The counters could not be loaded.')).toBeInTheDocument();
    await openTab('Portals');
    expect(await screen.findByRole('alert')).toHaveTextContent('The portals could not be loaded');
    await openTab('Sources');
    expect(await screen.findByRole('alert')).toHaveTextContent('The sources could not be loaded');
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

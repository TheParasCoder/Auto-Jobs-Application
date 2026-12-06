import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  ApplicationRef,
  JobDetail,
  MatchClass,
  Portal,
  RouteBody,
  RouteFilter,
  SearchRun,
  SearchRunStatus,
  TargetLocation,
} from '@jaa/contracts';
import {
  Banner,
  Button,
  EmptyState,
  ErrorState,
  errorMessage,
  Skeleton,
  TabPanel,
  Tabs,
  type TabItem,
} from '../../components';
import { api, isNetworkFailure, newIdempotencyKey } from '../../lib/api-client';
import { formatDateTime, formatNumber } from '../../lib/format';
import { updatePrefs } from '../../lib/prefs';
import { announce } from '../../state/announce';
import { queryKey, useApiQuery } from '../../state/api';
import { invalidateQueries, setQueryData } from '../../state/query';
import { useShell } from '../../state/shell';
import { CountersPanel } from './Counters';
import './find-jobs.css';
import { JobDetailView } from './JobDetailView';
import { formatLocation, hasResults, isActiveRun, ROUTE_FILTER_OPTIONS, SEARCH_STATUS_LABEL } from './labels';
import { ManualImportDialog } from './ManualImportDialog';
import { PortalCards } from './PortalCards';
import { resultTitleId } from './ResultCard';
import { ResultsPanel } from './ResultsPanel';
import { RouteFilterControl } from './RouteFilterControl';
import { LocationsEditor, TitlesEditor } from './SearchTermEditors';
import {
  checked,
  isCounters,
  isPolicy,
  isPortalList,
  isPreferencesAnswer,
  isSearchLatest,
  isSearchRun,
  isSourceList,
  isSuggestedTitles,
  malformedAnswer,
} from './shape';
import { SourceList } from './SourceList';
import { useResults } from './use-results';

export { FindJobsHeaderCounters } from './Counters';
export { onQueueFocusRequest, peekQueueFocus, requestQueueFocus, takeQueueFocus } from './queue-handoff';

/** How often a queued or running search is asked for its state (only while the panel is visible). */
export const SEARCH_POLL_MS = 2000;

const TAB_PREFIX = 'jaa-find-jobs';
type TabId = 'search' | 'portals' | 'sources';
type StartBody = RouteBody<'searchStart'>;

const COUNTERS = queryKey('countersGet');
const SOURCES = queryKey('sourcesList');

const listText = (items: readonly string[]): string => new Intl.ListFormat(undefined).format(items);

function RunProgress({ run }: { run: SearchRun }): ReactNode {
  const routeLabel = ROUTE_FILTER_OPTIONS.find((option) => option.value === run.params.routeFilter)?.label;
  const summary = (
    <p className="jaa-hint">
      Titles: {run.params.titles.length === 0 ? 'none' : listText(run.params.titles)}
      {run.params.titlesSource === 'suggested' ? ' (suggested from your CV)' : ''}. Locations:{' '}
      {run.params.locations.length === 0 ? 'none' : listText(run.params.locations.map(formatLocation))}.
      {routeLabel === undefined ? '' : ` ${routeLabel}.`}
    </p>
  );
  if (isActiveRun(run.status)) {
    return (
      <div className="jaa-fj-note" role="status">
        <p>
          <strong>{SEARCH_STATUS_LABEL[run.status]}.</strong>{' '}
          {run.status === 'queued' ? 'It starts in a moment.' : 'Jobs are being matched to your profile.'}{' '}
          This page updates by itself.
        </p>
        <progress className="jaa-fj-progress" aria-label="Search progress" />
        {summary}
      </div>
    );
  }
  if (run.status === 'failed') {
    return (
      <Banner tone="danger" title="The search failed">
        No results were produced{run.errorCode === null ? '' : ` (reason code: ${run.errorCode})`}. You can
        start the search again.
      </Banner>
    );
  }
  return (
    <div>
      <p>
        <strong>{SEARCH_STATUS_LABEL[run.status]}</strong>
        {run.finishedAt === null ? '' : ` on ${formatDateTime(run.finishedAt)}`}.
      </p>
      {summary}
    </div>
  );
}

export function FindJobsScreen(): ReactNode {
  const { online } = useShell();
  const portals = checked(useApiQuery('portalsList'), isPortalList);
  const sources = checked(useApiQuery('sourcesList'), isSourceList);
  const prefs = checked(useApiQuery('preferencesGet'), isPreferencesAnswer);
  const policy = checked(useApiQuery('policyGet', {}, { staleMs: 60_000 }), isPolicy);
  const latest = checked(useApiQuery('searchLatest'), isSearchLatest);

  // --- the search run -------------------------------------------------------------------------
  const [startedRunId, setStartedRunId] = useState<string | null>(null);
  const latestRun = latest.data?.run ?? null;
  const runId = startedRunId ?? latestRun?.id ?? null;
  const runQuery = checked(
    useApiQuery('searchGet', runId === null ? null : { params: { runId } }, {
      pollMs: (data) =>
        data !== undefined && isSearchRun(data) && isActiveRun(data.status) ? SEARCH_POLL_MS : false,
    }),
    isSearchRun,
  );
  const run: SearchRun | null =
    runQuery.data ?? (latestRun !== null && latestRun.id === runId ? latestRun : null);
  const counters = checked(
    useApiQuery('countersGet', { query: runId === null ? {} : { runId } }),
    isCounters,
  );

  // --- parameters of the next search (and filters of the list) ---------------------------------
  const saved = prefs.data?.data;
  const wantsSuggestions = saved !== undefined && saved.useSuggestedTitles && saved.targetTitles.length === 0;
  const suggested = checked(
    useApiQuery('profileSuggestedTitles', wantsSuggestions ? {} : null),
    isSuggestedTitles,
  );
  const [chosenFilter, setChosenFilter] = useState<RouteFilter | null>(null);
  const [editedTitles, setEditedTitles] = useState<string[] | null>(null);
  const [editedLocations, setEditedLocations] = useState<TargetLocation[] | null>(null);
  const [classification, setClassification] = useState<MatchClass | null>(null);

  const routeFilter: RouteFilter = chosenFilter ?? saved?.routeFilter ?? 'all';
  const savedTitles: readonly string[] =
    saved === undefined
      ? []
      : saved.targetTitles.length > 0
        ? saved.targetTitles
        : wantsSuggestions
          ? (suggested.data?.titles ?? []).map((entry) => entry.title)
          : [];
  const titles = editedTitles ?? savedTitles;
  const locations = editedLocations ?? saved?.locations ?? [];
  const titlesOrigin =
    editedTitles !== null
      ? 'Changed for this search only. Your saved preferences stay as they are.'
      : wantsSuggestions
        ? 'Suggested from your CV, because your preferences name no titles.'
        : 'From your preferences.';
  const locationsOrigin =
    editedLocations !== null
      ? 'Changed for this search only. Your saved preferences stay as they are.'
      : 'From your preferences.';

  // --- results --------------------------------------------------------------------------------
  const prefsSettled = prefs.data !== undefined || prefs.status === 'error';
  const results = useResults(
    run !== null && hasResults(run.status) && prefsSettled
      ? { runId: run.id, route: routeFilter, classification }
      : null,
  );

  // Queued/running -> finished: say so and refresh what the run changed.
  const seen = useRef<{ id: string; status: SearchRunStatus } | null>(null);
  useEffect(() => {
    if (run === null) return;
    const previous = seen.current;
    seen.current = { id: run.id, status: run.status };
    if (previous === null || previous.id !== run.id) return;
    if (!isActiveRun(previous.status) || isActiveRun(run.status)) return;
    announce(
      run.status === 'failed'
        ? 'Search failed'
        : `${SEARCH_STATUS_LABEL[run.status]}: ${formatNumber(run.counts.uniqueMatches)} unique matches`,
    );
    invalidateQueries(COUNTERS);
    invalidateQueries(SOURCES);
  }, [run]);

  // --- start search (idempotent: a retry of the same request reuses its key) -------------------
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<unknown>(undefined);
  const startAttempt = useRef<{ content: string; key: string } | null>(null);

  const boards = sources.data?.boards;
  const portalOnly = boards !== undefined && !boards.some((board) => board.enabled);
  const runActive = run !== null && isActiveRun(run.status);

  const startSearch = (): void => {
    const body: StartBody = {
      routeFilter,
      ...(editedTitles === null ? {} : { titles: editedTitles }),
      ...(editedLocations === null ? {} : { locations: editedLocations }),
    };
    const content = JSON.stringify(body);
    if (startAttempt.current?.content !== content)
      startAttempt.current = { content, key: newIdempotencyKey() };
    setStarting(true);
    setStartError(undefined);
    api.call('searchStart', { body, idempotencyKey: startAttempt.current.key }).then(
      (started) => {
        if (!isSearchRun(started)) {
          setStarting(false);
          setStartError(malformedAnswer());
          return;
        }
        startAttempt.current = null;
        setQueryData(queryKey('searchGet', { params: { runId: started.id } }), started);
        setStartedRunId(started.id);
        setStarting(false);
        setClassification(null);
        announce('Search started');
        invalidateQueries(COUNTERS);
        void updatePrefs({ lastSearchRunId: started.id }).catch(() => undefined);
      },
      (error: unknown) => {
        setStarting(false);
        setStartError(error);
      },
    );
  };

  let startBlocked: string | null = null;
  if (!online) startBlocked = 'You are offline. A search can start when the connection is back.';
  else if (portalOnly) startBlocked = 'No job source is switched on, so there is nothing to search.';
  else if (runActive) startBlocked = 'A search is already running.';
  else if (editedTitles !== null && editedTitles.length === 0) {
    startBlocked = 'Add at least one job title, or reset to your preferences.';
  }

  // --- sources that failed --------------------------------------------------------------------
  const boardNames = new Map((boards ?? []).map((board) => [board.id, board.companyName]));
  const providerNames = new Map(
    (policy.data?.providers ?? []).map((provider) => [provider.id as string, provider.displayName]),
  );
  const failedSources: string[] =
    run !== null && !isActiveRun(run.status)
      ? run.coverage
          .filter((entry) => entry.state === 'failed')
          .map((entry) => boardNames.get(entry.boardId) ?? 'a source that is no longer listed')
      : (boards ?? [])
          .filter((board) => board.enabled && board.coverage.state === 'failed')
          .map((board) => board.companyName);
  const showFailedSources = failedSources.length > 0 || run?.status === 'partial';

  // --- tabs, detail view, manual import -------------------------------------------------------
  const [chosenTab, setChosenTab] = useState<TabId | null>(null);
  const tab: TabId = chosenTab ?? (portalOnly ? 'portals' : 'search');
  const [detailJobId, setDetailJobId] = useState<string | null>(null);
  const [importPortal, setImportPortal] = useState<Portal | null>(null);
  const [imported, setImported] = useState<JobDetail | null>(null);
  const returnFocusTo = useRef<string | null>(null);

  const openDetail = (jobId: string): void => {
    returnFocusTo.current = jobId;
    setDetailJobId(jobId);
  };
  const closeDetail = (): void => setDetailJobId(null);
  useEffect(() => {
    if (detailJobId !== null || returnFocusTo.current === null) return;
    const target =
      document.getElementById(resultTitleId(returnFocusTo.current)) ??
      document.getElementById(`${TAB_PREFIX}-tab-${tab}`);
    returnFocusTo.current = null;
    target?.focus();
  }, [detailJobId, tab]);

  const onApplication = (jobId: string, application: ApplicationRef): void =>
    results.patch(jobId, (item) => ({ ...item, application }));

  const onJobChanged = (job: JobDetail): void => {
    results.patch(job.id, (item) => ({
      ...item,
      job: { ...item.job, route: job.route, status: job.status },
    }));
    // The label decides whether the job passes the Easy / on-site filter.
    if (routeFilter === 'easy_onsite') results.reload();
  };

  const onImported = (job: JobDetail): void => {
    setQueryData(queryKey('jobGet', { params: { jobId: job.id } }), job);
    setImportPortal(null);
    setImported(job);
    announce(`Added ${job.title} at ${job.company} as a manual entry`);
  };

  const tabs: TabItem<TabId>[] = [
    { id: 'search', label: 'Search' },
    { id: 'portals', label: 'Portals' },
    { id: 'sources', label: 'Sources' },
  ];

  const portalOnlyBanner = !portalOnly ? null : (
    <Banner
      tone="info"
      title="No job source is switched on"
      {...(tab === 'portals'
        ? {}
        : {
            action: (
              <Button size="sm" onClick={() => setChosenTab('portals')}>
                Go to the portals
              </Button>
            ),
          })}
    >
      The assistant can only search approved employer job boards, and none is available to you right now. You
      can still use the big job portals: open one, find a job there, then choose “Add a job from this portal”
      to bring it into your list. The assistant never reads or sends anything on those sites.
    </Banner>
  );

  // --- panels ---------------------------------------------------------------------------------
  const searchPanel = (
    <div className="jaa-stack">
      <section className="jaa-stack" aria-label="Search settings">
        <h3>Search</h3>
        {prefs.data === undefined ? (
          prefs.status === 'error' ? (
            <ErrorState
              title="Your search settings could not be loaded"
              error={prefs.error}
              onRetry={prefs.refetch}
              retryDisabled={!online && isNetworkFailure(prefs.error)}
            />
          ) : (
            <Skeleton lines={4} label="Loading your search settings" />
          )
        ) : (
          <>
            <RouteFilterControl value={routeFilter} onChange={setChosenFilter} />
            <TitlesEditor titles={titles} onChange={setEditedTitles} origin={titlesOrigin} />
            <LocationsEditor locations={locations} onChange={setEditedLocations} origin={locationsOrigin} />
            {editedTitles === null && editedLocations === null ? null : (
              <div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditedTitles(null);
                    setEditedLocations(null);
                    announce('Titles and locations are back to your preferences');
                  }}
                >
                  Reset to my preferences
                </Button>
              </div>
            )}
            <div className="jaa-stack jaa-stack--tight">
              <Button
                variant="primary"
                block
                busy={starting}
                disabled={startBlocked !== null}
                aria-describedby={startBlocked === null ? undefined : `${TAB_PREFIX}-start-reason`}
                onClick={startSearch}
              >
                Start Search
              </Button>
              {startBlocked === null ? null : (
                <p className="jaa-hint" id={`${TAB_PREFIX}-start-reason`}>
                  {startBlocked}
                </p>
              )}
            </div>
          </>
        )}
        {startError === undefined ? null : (
          <Banner tone="danger" title="The search did not start" onDismiss={() => setStartError(undefined)}>
            {errorMessage(startError)}
          </Banner>
        )}
      </section>

      {run === null ? null : <RunProgress run={run} />}

      {!showFailedSources ? null : (
        <Banner
          tone="warning"
          title={
            run !== null && !isActiveRun(run.status)
              ? 'Some sources were missing from this search'
              : 'Some sources could not be updated'
          }
          action={
            <Button size="sm" onClick={() => setChosenTab('sources')}>
              See all sources
            </Button>
          }
        >
          {failedSources.length === 0
            ? 'At least one source could not be read.'
            : `Could not be read: ${listText(failedSources)}.`}{' '}
          Jobs from there may be missing or out of date. The other results are complete.
        </Banner>
      )}

      {run === null ? (
        latest.data === undefined ? (
          latest.status === 'error' ? (
            <ErrorState
              title="Your last search could not be loaded"
              error={latest.error}
              onRetry={latest.refetch}
              retryDisabled={!online && isNetworkFailure(latest.error)}
            />
          ) : (
            <Skeleton lines={3} label="Loading your last search" />
          )
        ) : (
          <EmptyState
            title="No search yet"
            description={
              portalOnly
                ? 'There is no job source to search. Use the Portals tab to find jobs and add them by hand.'
                : 'Check the titles and locations above, then choose Start Search.'
            }
          />
        )
      ) : hasResults(run.status) ? (
        <ResultsPanel
          results={results}
          routeFilter={routeFilter}
          classification={classification}
          onClassification={setClassification}
          onOpen={openDetail}
          onApplication={onApplication}
        />
      ) : null}
    </div>
  );

  const portalsPanel = (
    <section className="jaa-stack" aria-label="Job portals">
      <h3>Job portals</h3>
      <p className="jaa-hint">
        These sites are only opened for you in a new tab. The assistant never reads pages, fills forms or
        sends anything there. When you find a job, add it here by hand.
      </p>
      {portals.data === undefined ? (
        portals.status === 'error' ? (
          <ErrorState
            title="The portals could not be loaded"
            error={portals.error}
            onRetry={portals.refetch}
            retryDisabled={!online && isNetworkFailure(portals.error)}
          />
        ) : (
          <Skeleton lines={4} label="Loading the portals" />
        )
      ) : portals.data.portals.length === 0 ? (
        <EmptyState
          title="No portals are available"
          description="The server lists no job portal right now."
        />
      ) : (
        <PortalCards portals={portals.data.portals} onAddJob={setImportPortal} canAdd={online} />
      )}
    </section>
  );

  const sourcesPanel = (
    <section className="jaa-stack" aria-label="Job sources">
      <h3>Job sources</h3>
      <p className="jaa-hint">
        Approved employer job boards that a search reads, and how current each one is. They are updated in the
        background.
      </p>
      {boards === undefined ? (
        sources.status === 'error' ? (
          <ErrorState
            title="The sources could not be loaded"
            error={sources.error}
            onRetry={sources.refetch}
            retryDisabled={!online && isNetworkFailure(sources.error)}
          />
        ) : (
          <Skeleton lines={4} label="Loading the sources" />
        )
      ) : boards.length === 0 ? (
        <EmptyState
          title="No job sources"
          description="No employer job board is available to you. Use the Portals tab to find jobs and add them by hand."
        />
      ) : (
        <SourceList boards={boards} providerNames={providerNames} loadedAt={sources.updatedAt} />
      )}
    </section>
  );

  const detailMatch =
    detailJobId === null ? null : (results.items.find((item) => item.job.id === detailJobId)?.match ?? null);

  return (
    <div className="jaa-stack jaa-fj">
      <h2>Find Jobs</h2>
      <CountersPanel
        counters={counters.data}
        isLoading={counters.isLoading}
        failed={counters.status === 'error'}
      />
      {imported === null ? null : (
        <Banner
          tone="success"
          title={`Added “${imported.title}” at ${imported.company}`}
          action={
            <Button size="sm" onClick={() => openDetail(imported.id)}>
              View job
            </Button>
          }
          onDismiss={() => setImported(null)}
        >
          Saved as a manual entry. From the job view you can save it or apply by hand; it is matched to your
          profile in your next search.
        </Banner>
      )}
      {portalOnlyBanner}

      {detailJobId === null ? null : (
        <JobDetailView
          key={detailJobId}
          jobId={detailJobId}
          match={detailMatch}
          providerNames={providerNames}
          onBack={closeDetail}
          onApplication={onApplication}
          onJobChanged={onJobChanged}
        />
      )}

      {/* Kept mounted behind the job view, so the list keeps its place and its loaded pages. */}
      <div className="jaa-stack" hidden={detailJobId !== null}>
        <div className="jaa-fj-tabs">
          <Tabs
            label="Find Jobs sections"
            tabs={tabs}
            activeId={tab}
            onChange={setChosenTab}
            idPrefix={TAB_PREFIX}
          />
        </div>
        <TabPanel idPrefix={TAB_PREFIX} tabId={tab}>
          {tab === 'search' ? searchPanel : tab === 'portals' ? portalsPanel : sourcesPanel}
        </TabPanel>
      </div>

      <ManualImportDialog
        portal={importPortal}
        onClose={() => setImportPortal(null)}
        onImported={onImported}
      />
    </div>
  );
}

// Jobs: one search card with one big "Find jobs" button, colourful result cards, and the four job
// sites as pills. Everything advanced (filters, job lists, look-alike jobs) sits behind "Filters".
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  ApplicationRef,
  JobDetail,
  MatchClass,
  RouteBody,
  RouteFilter,
  SearchRun,
  SearchRunStatus,
  TargetLocation,
} from '@jaa/contracts';
import {
  Banner,
  BigButton,
  Button,
  Card,
  EmptyState,
  ErrorState,
  errorMessage,
  Icon,
  ScreenTitle,
  Skeleton,
} from '../../components';
import { api, isNetworkFailure, newIdempotencyKey } from '../../lib/api-client';
import { formatDateTime, formatNumber } from '../../lib/format';
import { readPrefs, updatePrefs } from '../../lib/prefs';
import { announce } from '../../state/announce';
import { queryKey, useApiQuery } from '../../state/api';
import { onIntent, peekIntent, takeIntent } from '../../state/intents';
import { invalidateQueries, setQueryData } from '../../state/query';
import { useShell } from '../../state/shell';
import { AutoApplyReview } from '../review-queue/AutoApplyReview';
import { AutoApplyControl, AutoApplyStrip } from './AutoApply';
import { Filters } from './Filters';
import './find-jobs.css';
import { JobDetailView } from './JobDetailView';
import { hasResults, isActiveRun, sameLocation, SEARCH_STATUS_LABEL } from './labels';
import { ManualImportDialog } from './ManualImportDialog';
import { JobSites } from './PortalCards';
import { resultTitleId } from './ResultCard';
import { ResultsPanel } from './ResultsPanel';
import { LocationsEditor, TitlesEditor } from './SearchTermEditors';
import {
  checked,
  isPolicy,
  isPortalList,
  isPreferencesAnswer,
  isSearchLatest,
  isSearchRun,
  isSourceList,
  isSuggestedTitles,
  malformedAnswer,
} from './shape';
import { useResults } from './use-results';

export { onQueueFocusRequest, peekQueueFocus, requestQueueFocus, takeQueueFocus } from './queue-handoff';

/** How often a queued or running search is asked for its state (only while the panel is visible). */
export const SEARCH_POLL_MS = 2000;

const ID_PREFIX = 'jaa-find-jobs';
const START_ID = `${ID_PREFIX}-start`;
type StartBody = RouteBody<'searchStart'>;

const COUNTERS = queryKey('countersGet');
const SOURCES = queryKey('sourcesList');

const listText = (items: readonly string[]): string => new Intl.ListFormat(undefined).format(items);

/** The places without their city ("Dubai, UAE" -> "anywhere in the UAE"), each country once. */
function widerPlaces(locations: readonly TargetLocation[]): TargetLocation[] {
  const wider: TargetLocation[] = [];
  for (const location of locations) {
    const whole: TargetLocation = { city: null, country: location.country };
    if (!wider.some((entry) => sameLocation(entry, whole))) wider.push(whole);
  }
  return wider;
}

function RunStatus({ run }: { run: SearchRun }): ReactNode {
  if (isActiveRun(run.status)) {
    return (
      <div className="jaa-fj-running" role="status">
        <span className="jaa-fj-running__icon" aria-hidden="true">
          <Icon name="search" size={22} />
        </span>
        <div className="jaa-fj-running__text">
          <p>
            <strong>{SEARCH_STATUS_LABEL[run.status]}…</strong> This updates by itself.
          </p>
          <progress className="jaa-fj-progress" aria-label="Search progress" />
        </div>
      </div>
    );
  }
  if (run.status === 'failed') {
    return (
      <Banner tone="danger" title="The search did not work">
        Please try again in a moment.
        {run.errorCode === null ? null : <span className="jaa-hint"> (Error: {run.errorCode})</span>}
      </Banner>
    );
  }
  return null;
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
  // The search cleared with "Reset" stays hidden (also after the panel is opened again).
  const [hiddenRunId, setHiddenRunId] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    // Home's "See matches" asks for the latest search, also one that "Reset" cleared from this list.
    const showLatest = (): void => {
      active = false;
      setHiddenRunId(null);
      setStartedRunId(null);
      void updatePrefs({ hiddenSearchRunId: null }).catch(() => undefined);
    };
    if (takeIntent('show-latest-search')) showLatest();
    else {
      readPrefs().then(
        (stored) => {
          if (active && stored.hiddenSearchRunId !== null) setHiddenRunId(stored.hiddenSearchRunId);
        },
        () => undefined,
      );
    }
    const stop = onIntent((intent) => {
      if (intent === 'show-latest-search' && takeIntent(intent)) showLatest();
    });
    return () => {
      active = false;
      stop();
    };
  }, []);
  const latestShown = latest.data?.run ?? null;
  const latestRun = latestShown !== null && latestShown.id === hiddenRunId ? null : latestShown;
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
  const [askAboutDuplicates, setAskAboutDuplicates] = useState(true);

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
  const edited = editedTitles !== null || editedLocations !== null;
  const origin = edited
    ? 'Changed for this search only. Your job wishes stay as they are.'
    : wantsSuggestions
      ? 'Job titles suggested from your CV.'
      : 'From your job wishes.';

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
        : `${SEARCH_STATUS_LABEL[run.status]}: ${formatNumber(run.counts.uniqueMatches)} jobs found`,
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

  const startSearch = (override: { locations?: TargetLocation[] } = {}): void => {
    const sentLocations = override.locations ?? editedLocations;
    const body: StartBody = {
      routeFilter,
      ...(editedTitles === null ? {} : { titles: editedTitles }),
      ...(sentLocations === null ? {} : { locations: sentLocations }),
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
        // The new run is the latest now: a later visit must not show the one before it.
        invalidateQueries(queryKey('searchLatest'));
        invalidateQueries(queryKey('homeSummary'));
        void updatePrefs({ lastSearchRunId: started.id }).catch(() => undefined);
      },
      (error: unknown) => {
        setStarting(false);
        setStartError(error);
      },
    );
  };

  let startBlocked: string | null = null;
  if (!online) startBlocked = 'You are offline. Try again when you are back online.';
  else if (portalOnly) startBlocked = 'No job list is open to you yet. Use the job sites below.';
  else if (runActive) startBlocked = 'A search is already running.';
  else if (editedTitles !== null && editedTitles.length === 0) {
    startBlocked = 'Add a job title first, or press Reset.';
  }

  const onWiderPlace = locations.some((location) => location.city !== null)
    ? (): void => {
        const wider = widerPlaces(locations);
        setEditedLocations(wider);
        announce('Searching the whole country');
        startSearch({ locations: wider });
      }
    : null;

  // --- sources that failed --------------------------------------------------------------------
  const boardNames = new Map((boards ?? []).map((board) => [board.id, board.companyName]));
  const providerNames = new Map(
    (policy.data?.providers ?? []).map((provider) => [provider.id as string, provider.displayName]),
  );
  const finishedRun = run !== null && !isActiveRun(run.status);
  const failedSources: string[] = finishedRun
    ? run.coverage
        .filter((entry) => entry.state === 'failed')
        .map((entry) => boardNames.get(entry.boardId) ?? 'a job list that is gone')
    : (boards ?? [])
        .filter((board) => board.enabled && board.coverage.state === 'failed')
        .map((board) => board.companyName);
  const showFailedSources = failedSources.length > 0 || run?.status === 'partial';

  // --- detail view, manual import -------------------------------------------------------------
  const [detailJobId, setDetailJobId] = useState<string | null>(null);
  // The Auto apply permission screen (first time on, or renewal; Home can ask for it).
  const [consentOpen, setConsentOpen] = useState(() => peekIntent('auto-apply-consent'));
  useEffect(() => {
    takeIntent('auto-apply-consent');
    return onIntent((intent) => {
      if (intent === 'auto-apply-consent' && takeIntent(intent)) setConsentOpen(true);
    });
  }, []);
  const [importOpen, setImportOpen] = useState(false);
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
      document.getElementById(resultTitleId(returnFocusTo.current)) ?? document.getElementById(START_ID);
    returnFocusTo.current = null;
    target?.focus();
  }, [detailJobId]);

  const onApplication = (jobId: string, application: ApplicationRef): void =>
    results.patch(jobId, (item) => ({ ...item, application }));

  const onJobChanged = (job: JobDetail): void => {
    results.patch(job.id, (item) => ({
      ...item,
      job: { ...item.job, route: job.route, status: job.status },
    }));
    // The note decides whether the job passes the Easy apply filter.
    if (routeFilter === 'easy_onsite') results.reload();
  };

  const onImported = (job: JobDetail): void => {
    setQueryData(queryKey('jobGet', { params: { jobId: job.id } }), job);
    setImportOpen(false);
    setImported(job);
    announce(`Added ${job.title} at ${job.company} as your own entry`);
  };

  // --- reset: back to the job wishes, no results, no remembered search -------------------------
  const canReset =
    !runActive &&
    !starting &&
    (edited || chosenFilter !== null || classification !== null || !askAboutDuplicates || run !== null);
  const reset = (): void => {
    const cleared = run?.id ?? latestShown?.id ?? null;
    setEditedTitles(null);
    setEditedLocations(null);
    setChosenFilter(null);
    setClassification(null);
    setAskAboutDuplicates(true);
    setStartedRunId(null);
    setStartError(undefined);
    setImported(null);
    if (cleared !== null) setHiddenRunId(cleared);
    startAttempt.current = null;
    void updatePrefs({ lastSearchRunId: null, hiddenSearchRunId: cleared }).catch(() => undefined);
    announce('Back to your job wishes. Results cleared.');
  };

  // --- parts ----------------------------------------------------------------------------------
  const searchCard = (
    <section className="jaa-card jaa-card--primary jaa-fj-search" aria-label="Search settings">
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
          <TitlesEditor titles={titles} onChange={setEditedTitles} />
          <LocationsEditor locations={locations} onChange={setEditedLocations} />
          <div className="jaa-fj-origin">
            <p className="jaa-hint">{origin}</p>
            <Button
              size="sm"
              variant="ghost"
              icon="close"
              disabled={!canReset}
              aria-describedby={`${ID_PREFIX}-reset-hint`}
              onClick={reset}
            >
              Reset
            </Button>
            <span className="jaa-visually-hidden" id={`${ID_PREFIX}-reset-hint`}>
              Back to your job wishes and filters. Clears the results.
            </span>
          </div>
          <BigButton
            id={START_ID}
            icon="search"
            busy={starting}
            disabled={startBlocked !== null}
            aria-describedby={startBlocked === null ? undefined : `${ID_PREFIX}-start-reason`}
            onClick={() => startSearch()}
          >
            Find jobs
          </BigButton>
          {startBlocked === null ? null : (
            <p className="jaa-hint jaa-fj-center" id={`${ID_PREFIX}-start-reason`}>
              {startBlocked}
            </p>
          )}
          <AutoApplyControl onNeedConsent={() => setConsentOpen(true)} />
        </>
      )}
      {startError === undefined ? null : (
        <Banner tone="danger" title="The search did not start" onDismiss={() => setStartError(undefined)}>
          {errorMessage(startError)}
        </Banner>
      )}
    </section>
  );

  const sitesSection = (
    <section className="jaa-fj-panel jaa-fj-panel--sites" aria-labelledby={`${ID_PREFIX}-sites`}>
      <h3 id={`${ID_PREFIX}-sites`} className="jaa-fj-section-title">
        <span aria-hidden="true">🌐 </span>Search on job sites
      </h3>
      {portals.data === undefined ? (
        portals.status === 'error' ? (
          <ErrorState
            title="The portals could not be loaded"
            error={portals.error}
            onRetry={portals.refetch}
            retryDisabled={!online && isNetworkFailure(portals.error)}
          />
        ) : (
          <Skeleton lines={2} label="Loading the job sites" />
        )
      ) : portals.data.portals.length === 0 ? (
        <p className="jaa-hint">No job site is available right now.</p>
      ) : (
        <JobSites portals={portals.data.portals} onAddJob={() => setImportOpen(true)} canAdd={online} />
      )}
    </section>
  );

  let resultsPart: ReactNode = null;
  if (run === null) {
    resultsPart =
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
      ) : portalOnly ? null : (
        <EmptyState
          icon="search"
          title="No search yet"
          description={
            <>
              Press <strong>Find jobs</strong>. We look for jobs that fit your CV.{' '}
              <span aria-hidden="true">🚀</span>
            </>
          }
        />
      );
  } else if (hasResults(run.status)) {
    resultsPart = (
      <ResultsPanel
        results={results}
        routeFilter={routeFilter}
        classification={classification}
        onClassification={setClassification}
        onAllRoutes={() => setChosenFilter('all')}
        onWiderPlace={onWiderPlace}
        searchBlocked={startBlocked !== null || starting}
        askAboutDuplicates={askAboutDuplicates}
        summary={
          run.finishedAt === null
            ? `${formatNumber(run.counts.uniqueMatches)} jobs found.`
            : `${formatNumber(run.counts.uniqueMatches)} jobs found · ${formatDateTime(run.finishedAt)}`
        }
        onOpen={openDetail}
        onApplication={onApplication}
      />
    );
  }

  const detailItem =
    detailJobId === null ? undefined : results.items.find((item) => item.job.id === detailJobId);

  return (
    <div className="jaa-stack jaa-fj">
      {imported === null ? null : (
        <Banner
          tone="success"
          title={`Added “${imported.title}” at ${imported.company}`}
          action={
            <Button
              size="sm"
              iconEnd="arrow"
              onClick={() => {
                openDetail(imported.id);
                setImported(null);
              }}
            >
              View job
            </Button>
          }
          onDismiss={() => setImported(null)}
        >
          It is in your list now. Open it to apply.
        </Banner>
      )}

      {!consentOpen ? null : (
        <AutoApplyReview
          purpose="switch"
          backLabel="Back to jobs"
          onCancel={() => setConsentOpen(false)}
          onSwitched={() => setConsentOpen(false)}
        />
      )}

      {detailJobId === null || consentOpen ? null : (
        <JobDetailView
          key={detailJobId}
          jobId={detailJobId}
          match={detailItem?.match ?? null}
          aliasCount={detailItem?.aliasCount ?? 1}
          providerNames={providerNames}
          onBack={closeDetail}
          onApplication={onApplication}
          onJobChanged={onJobChanged}
        />
      )}

      {/* Kept mounted behind the job view, so the list keeps its place and its loaded pages. */}
      <div className="jaa-stack" hidden={detailJobId !== null || consentOpen}>
        <ScreenTitle title="Find jobs" subtitle="Jobs that fit your CV." icon="search" />
        {!portalOnly ? null : (
          <Card tone="info" icon="info" title="No job list to search yet" level={3}>
            <p>Use the big job sites below. Add the jobs you like here.</p>
          </Card>
        )}
        {portalOnly ? sitesSection : null}
        {searchCard}
        <Filters
          routeFilter={routeFilter}
          onRouteFilter={setChosenFilter}
          classification={classification}
          onClassification={setClassification}
          askAboutDuplicates={askAboutDuplicates}
          onAskAboutDuplicates={setAskAboutDuplicates}
          sources={sources}
          online={online}
        />
        {run === null ? null : <RunStatus run={run} />}
        {run === null ? null : <AutoApplyStrip search={run} />}
        {!showFailedSources ? null : (
          <p className="jaa-fj-warn-line" role="status">
            <Icon name="alert" size={16} />
            <span>
              {finishedRun ? 'Some job lists did not answer' : 'Some job lists could not be updated'}
              {failedSources.length === 0 ? '.' : `: ${listText(failedSources)}.`} A few jobs may be missing.
            </span>
          </p>
        )}
        {resultsPart}
        {portalOnly ? null : sitesSection}
      </div>

      <ManualImportDialog
        open={importOpen}
        portals={portals.data?.portals ?? []}
        onClose={() => setImportOpen(false)}
        onImported={onImported}
      />
    </div>
  );
}

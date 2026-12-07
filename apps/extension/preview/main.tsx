// Dev-only entry of the preview page: the real App with an in-memory chrome stub and a fake API.
// Open http://<dev server>/?state=<scenario> (see scenarios.ts and states/*.ts for the list).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/styles/index.css';
import { installChromeStub } from './chrome-stub';
import { fakeFetch, isScenario, SCENARIOS, setupOf, USER, type Scenario } from './scenarios';
import { FIND_JOBS_STATES } from './states/find-jobs';
import { isLifecycleState, LIFECYCLE_STATES, lifecycleSetup, withLifecycleState } from './states/lifecycle';
import { isQueueState, QUEUE_STATES, queueSetup, withQueueStates } from './states/review-queue';
import { isSetupState, SETUP_STATES, withSetupState } from './states/setup';

const ALL_STATES = [
  ...SCENARIOS,
  ...Object.keys(SETUP_STATES),
  ...Object.keys(FIND_JOBS_STATES),
  ...QUEUE_STATES,
  ...LIFECYCLE_STATES,
];

const isFindJobsState = (value: string): value is keyof typeof FIND_JOBS_STATES =>
  Object.hasOwn(FIND_JOBS_STATES, value);

const jsonReply = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A preview state: the base scenario it starts from, its fake API and its remembered place. */
function resolveState(wanted: string): { scenario: Scenario; fetch: typeof fetch; lastTab?: string } {
  if (isScenario(wanted)) return { scenario: wanted, fetch: fakeFetch(wanted) };
  if (isFindJobsState(wanted)) {
    const state = FIND_JOBS_STATES[wanted];
    const base = fakeFetch(state.base);
    const routes = state.routes.map((route) => ({ ...route, pattern: new RegExp(route.path) }));
    return {
      scenario: state.base,
      fetch: async (input, init) => {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
        const method = init?.method ?? 'GET';
        const route = routes.find((entry) => entry.method === method && entry.pattern.test(url.pathname));
        if (route === undefined) return base(input, init);
        await new Promise((resolve) => setTimeout(resolve, 60));
        return jsonReply(route.status, route.body);
      },
    };
  }
  if (isLifecycleState(wanted)) {
    const setup = lifecycleSetup(wanted);
    return {
      scenario: setup.base,
      fetch: withLifecycleState(wanted, fakeFetch(setup.base)),
      lastTab: setup.lastTab,
    };
  }
  if (isQueueState(wanted)) {
    return {
      scenario: 'applied',
      fetch: withQueueStates(wanted, fakeFetch('applied')),
      lastTab: queueSetup(wanted).lastTab,
    };
  }
  // Last: this guard narrows to `string`, so nothing can be checked after it.
  if (isSetupState(wanted)) {
    const base = SETUP_STATES[wanted]?.base ?? 'setup-cv';
    return { scenario: base, fetch: withSetupState(wanted, fakeFetch(base)) };
  }
  return { scenario: 'home', fetch: fakeFetch('home') };
}

async function start(): Promise<void> {
  const wanted = new URLSearchParams(location.search).get('state') ?? 'home';
  const state = resolveState(wanted);
  const scenario = state.scenario;
  document.title = `Preview: ${ALL_STATES.includes(wanted) ? wanted : scenario}`;

  installChromeStub();
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: state.fetch });

  // Imported after the stubs exist, so nothing reads the real globals first.
  const [{ App }, { writeSession }, { PREFS_KEY }] = await Promise.all([
    import('../src/sidepanel/App'),
    import('../src/lib/session-store'),
    import('../src/lib/prefs'),
  ]);
  const setup = setupOf(scenario);
  if (setup.signedIn) {
    await writeSession({
      accessToken: 'preview-access',
      accessExpiresAt: '2099-01-01T00:00:00.000Z',
      refreshToken: 'preview-refresh',
      refreshExpiresAt: '2099-01-01T08:00:00.000Z',
      user: USER,
    });
  }
  await chrome.storage.local.set({
    [PREFS_KEY]: {
      lastTab: state.lastTab ?? setup.lastTab,
      lastSearchRunId: null,
      hiddenSearchRunId: null,
      dismissedHints: [],
    },
  });

  const container = document.getElementById('root');
  if (container === null) throw new Error('preview/index.html has no #root element');
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  console.info(`[preview] state "${wanted}". Others: ${ALL_STATES.join(', ')}`);
}

void start();

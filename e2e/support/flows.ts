// Steps several tests share: the real sign-in through Chrome's auth window, reading the session the
// extension stored, onboarding through the API, a search, and moving around the panel.
//
// Selectors are roles and key words, never CSS classes or exact sentences: the panel is being redesigned
// and its copy changes. The demo sign-in page is the server's own (stable) markup.
import type { BrowserContext, Locator, Page, Worker } from '@playwright/test';

import type { PreferencesDocument, ProfileRevision, ProfileState, Resume, SearchRun } from './api.ts';
import { Api, waitFor } from './api.ts';
import type { E2eAccount } from './env.ts';
import { API_ORIGIN, CV_FILE, EXTENSION_ID } from './env.ts';
import { expect } from './fixtures.ts';

export const SESSION_KEY = 'jaa.session';

export interface StoredSession {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: string;
  user: { id: string; email: string; displayName: string | null };
}

/** The sign-in button of the demo accounts (test builds only). */
export function demoSignInButton(panel: Page): Locator {
  return panel.getByRole('button', { name: /demo/i });
}

/** Reads the session the extension keeps in chrome.storage.session, through its service worker. */
export async function readStoredSession(serviceWorker: Worker): Promise<StoredSession | null> {
  const stored = await serviceWorker.evaluate(
    async (key): Promise<unknown> => (await chrome.storage.session.get(key))[key],
    SESSION_KEY,
  );
  return (stored ?? null) as StoredSession | null;
}

/**
 * Signs in through the extension exactly like a person: the panel's demo button opens Chrome's
 * auth window (`chrome.identity.launchWebAuthFlow`), the account is chosen on the API's own page, Chrome
 * closes the window on the chromiumapp.org redirect, and the panel redeems the code with PKCE.
 */
export async function signInThroughAuthWindow(
  context: BrowserContext,
  panel: Page,
  serviceWorker: Worker,
  account: Pick<E2eAccount, 'displayName' | 'email'>,
): Promise<StoredSession> {
  const button = demoSignInButton(panel);
  await expect(button).toBeEnabled({ timeout: 20_000 });
  // The auth window is a separate popup window with no opener: a context "page" event, not a "popup".
  const authPagePromise = context.waitForEvent('page', { timeout: 15_000 });
  await button.click();
  const authPage = await authPagePromise;
  await authPage.waitForLoadState('domcontentloaded');
  expect(authPage.url()).toMatch(new RegExp(`^${escapeRegExp(API_ORIGIN)}/v1/auth/dev/start\\?`));
  expect(new URL(authPage.url()).searchParams.get('redirect_uri')).toBe(
    `https://${EXTENSION_ID}.chromiumapp.org/auth`,
  );
  const closed = authPage.waitForEvent('close', { timeout: 15_000 });
  await authPage.getByRole('button', { name: new RegExp(escapeRegExp(account.displayName)) }).click();
  await closed; // Chrome closes the window itself on the redirect.

  const session = await waitFor(
    'the session in chrome.storage.session',
    () => readStoredSession(serviceWorker),
    (value) => value !== null,
    { timeoutMs: 15_000 },
  );
  if (session === null) throw new Error('no session stored');
  expect(session.user.email).toBe(account.email);
  // The panel left the sign-in screen.
  await expect(demoSignInButton(panel)).toBeHidden({ timeout: 15_000 });
  return session;
}

/** Signs in and returns an API client with the extension's own token. */
export async function signInForApi(
  context: BrowserContext,
  panel: Page,
  serviceWorker: Worker,
  account: E2eAccount,
): Promise<{ api: Api; session: StoredSession }> {
  const session = await signInThroughAuthWindow(context, panel, serviceWorker, account);
  return { api: new Api(session.accessToken), session };
}

/** What the standard candidate wants: IT support / network roles in Dubai and Abu Dhabi. */
export const STANDARD_PREFERENCES = {
  targetTitles: ['IT Support Engineer', 'Network Engineer'],
  useSuggestedTitles: false,
  locations: [
    { city: 'Dubai', country: 'AE' },
    { city: 'Abu Dhabi', country: 'AE' },
  ],
  workModes: ['onsite', 'hybrid'],
  employmentTypes: ['full_time'],
  relocation: { willing: 'yes' },
  market: { country: 'AE', currency: 'AED' },
} as const;

const ALWAYS = { reusePermission: 'always', expiresAt: null } as const;

/** The standard verified answers (fixtures spec): every question of the simple sample forms resolves. */
export const STANDARD_ANSWERS = [
  {
    key: 'relocation',
    scope: { country: 'AE', city: 'Dubai' },
    state: 'answered',
    value: { answer: 'yes', conditions: null },
    ...ALWAYS,
  },
  {
    key: 'relocation',
    scope: { country: 'AE', city: 'Abu Dhabi' },
    state: 'answered',
    value: { answer: 'yes', conditions: null },
    ...ALWAYS,
  },
  {
    key: 'compensation.expected',
    scope: { country: 'AE' },
    state: 'answered',
    value: {
      money: {
        type: 'amount',
        amount: 10_000,
        currency: 'AED',
        period: 'month',
        basis: 'gross',
        component: 'base',
      },
      allowPeriodConversion: false,
    },
    ...ALWAYS,
  },
  { key: 'compensation.current', scope: {}, state: 'prefer_not_to_say', value: null, ...ALWAYS },
  { key: 'notice_period', scope: {}, state: 'answered', value: { days: 30 }, ...ALWAYS },
  { key: 'earliest_start', scope: {}, state: 'answered', value: { afterNoticePeriod: true }, ...ALWAYS },
  {
    key: 'work_authorization',
    scope: { country: 'AE' },
    state: 'answered',
    value: { answer: 'no', detail: null },
    ...ALWAYS,
  },
  {
    key: 'sponsorship_required',
    scope: { country: 'AE' },
    state: 'answered',
    value: { answer: 'yes' },
    ...ALWAYS,
  },
  {
    key: 'experience.skill',
    scope: { skillId: 'fortinet' },
    state: 'answered',
    value: { months: 30 },
    ...ALWAYS,
  },
] as const;

/** Waits until the background worker has scanned and parsed the CV. */
export function waitForParsed(api: Api, resumeId: string): Promise<Resume> {
  return waitFor(
    `CV ${resumeId} to be parsed`,
    () => api.get<Resume>(`/v1/resumes/${resumeId}`),
    (resume) => !['quarantined', 'processing', 'uploaded', 'scanning', 'parsing'].includes(resume.status),
    { timeoutMs: 60_000 },
  );
}

/**
 * The whole onboarding through the API routes the panel uses: upload, parse, take the proposal,
 * approve, select the CV, preferences, answers, questionnaire. Returns the CV id.
 */
export async function onboardThroughApi(api: Api): Promise<string> {
  const uploaded = await api.uploadCv(CV_FILE);
  const resume = await waitForParsed(api, uploaded.id);
  expect(resume.status).toBe('parsed');

  const state = await api.get<ProfileState>('/v1/profile');
  const proposal = state.pendingProposals.find((item) => item.resumeId === resume.id);
  if (proposal === undefined) throw new Error('the parsed CV produced no proposal');
  const draft = await api.post<ProfileRevision>(`/v1/profile/proposals/${proposal.extractionId}/apply`, {
    takeFields: [
      'contact.fullName',
      'contact.email',
      'contact.phone',
      'contact.location',
      'headline',
      'summary',
    ],
    addNewItems: true,
  });
  await api.post<ProfileRevision>('/v1/profile/approve', {
    expectedVersion: draft.version,
    confirmedTotalMonths: draft.data.experience.suggestedTotalMonths,
  });
  await api.post(`/v1/resumes/${resume.id}/select`);

  const current = await api.get<PreferencesDocument>('/v1/preferences');
  await api.put('/v1/preferences', {
    data: { ...current.data, ...STANDARD_PREFERENCES },
    expectedVersion: current.version === 0 ? null : current.version,
  });
  for (const answer of STANDARD_ANSWERS) await api.put('/v1/answers', answer);
  await api.post('/v1/questionnaire/complete');
  return resume.id;
}

/** Starts a search and waits until the worker finished it. */
export async function searchThroughApi(api: Api, body: Record<string, unknown> = {}): Promise<SearchRun> {
  const queued = await api.post<SearchRun>('/v1/searches', body, { expect: [202] });
  return waitFor(
    'the search to finish',
    () => api.get<SearchRun>(`/v1/searches/${queued.id}`),
    (run) => run.status !== 'queued' && run.status !== 'running',
    { timeoutMs: 60_000 },
  );
}

/**
 * Opens one of the panel's places (a tab, a button or a link whose name matches). Returns false when
 * the current layout has no such control, so a test can fall back to an API-level check.
 */
export async function openPlace(panel: Page, name: RegExp): Promise<boolean> {
  for (const role of ['tab', 'link', 'button'] as const) {
    const control = panel.getByRole(role, { name }).first();
    if ((await control.count()) > 0 && (await control.isVisible())) {
      await control.click();
      return true;
    }
  }
  return false;
}

/** Reloads the panel tab (the panel loads `me` and lists when it opens). */
export async function reopenPanel(panel: Page): Promise<void> {
  await panel.reload();
  await panel.waitForLoadState('domcontentloaded');
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

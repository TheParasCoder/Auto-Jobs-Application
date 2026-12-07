// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Counters, HomeSummary, Me, NextAction } from '@jaa/contracts';
import { installChromeMock } from '../../../test/chrome-mock';
import { apiError, installFakeApi, json, tokens, type FakeApi } from '../../../test/fake-api';
import { writeSession } from '../../lib/session-store';
import { clearIntents, peekIntent } from '../../state/intents';
import { clearQueryCache } from '../../state/query';
import { ShellContext, type ScreenId, type Shell } from '../../state/shell';
import { peekQueueFocus, takeQueueFocus } from '../find-jobs/queue-handoff';
import { makeApplication, makeJob } from '../review-queue/testing/harness';
import {
  describeNextAction,
  firstName,
  HomeScreen,
  readCounters,
  readHomeSummary,
  setupHint,
  setupPlan,
  setupSteps,
} from '.';

const done: Me['onboarding'] = {
  hasParsedCv: true,
  activeCvId: '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11',
  hasApprovedProfile: true,
  questionnaireComplete: true,
  complete: true,
};
const nothing: Me['onboarding'] = {
  hasParsedCv: false,
  activeCvId: null,
  hasApprovedProfile: false,
  questionnaireComplete: false,
  complete: false,
};

const APP_ID = '7b0d2c1e-3f4a-4b5c-8d6e-0a1b2c3d4e01';

const counters = (
  overrides: Partial<Counters['applications']> = {},
  search: Counters['search'] = null,
): Counters => ({
  search,
  applications: {
    ready: 0,
    needsReview: 0,
    inProgress: 0,
    confirmedSubmitted: 0,
    manuallyReported: 0,
    ...overrides,
  },
});

const action = (kind: NextAction['kind'], count = 0, applicationId: string | null = null): NextAction => ({
  kind,
  count,
  applicationId,
  searchRunId: null,
});

function summary(overrides: Partial<HomeSummary> = {}): HomeSummary {
  return {
    journeyStep: 'apply',
    nextAction: action('submit_guided', 8),
    counters: counters({ ready: 8, confirmedSubmitted: 3, manuallyReported: 2 }),
    outcomes: { heard_back: 2, interview: 3, offer: 1, rejected: 0, no_reply: 0, withdrew: 0 },
    followUps: {
      items: [
        {
          applicationId: APP_ID,
          job: makeJob({ title: 'IT Technician', company: 'Wide World Importers' }),
          status: 'submitted_manual',
          sentAt: '2026-11-20T09:00:00.000Z',
          daysSince: 16,
        },
      ],
      total: 3,
    },
    autoApply: {
      enabled: false,
      enabledAt: null,
      consentReceiptId: null,
      consent: null,
      run: null,
      submissionsEnabled: false,
    },
    ...overrides,
  };
}

let api: FakeApi;
let answer: unknown;

beforeEach(async () => {
  installChromeMock();
  await writeSession(tokens('home'));
  answer = summary();
  api = installFakeApi((request) => {
    if (request.url.pathname === '/v1/home') return json(200, answer);
    if (request.method === 'PUT' && request.url.pathname === `/v1/applications/${APP_ID}/outcome`) {
      return json(
        200,
        makeApplication({
          status: 'submitted_manual',
          outcome: 'interview',
          outcomeAt: '2026-12-06T09:00:00.000Z',
        }),
      );
    }
    return apiError(404, 'not_found');
  });
});
afterEach(() => {
  clearQueryCache();
  clearIntents();
  takeQueueFocus();
});

function renderHome(onboarding: Me['onboarding'] = done, displayName: string | null = 'Asha Verma') {
  const navigate = vi.fn<(screen: ScreenId) => void>();
  const shell: Shell = {
    me: {
      user: { ...tokens('x').user, displayName },
      onboarding,
      env: 'test',
      features: { submissionsEnabled: false, devAuth: false },
    },
    refreshMe: () => undefined,
    screen: 'find-jobs',
    navigate,
    online: true,
  };
  render(
    <ShellContext value={shell}>
      <HomeScreen />
    </ShellContext>,
  );
  return { navigate };
}

describe('Home: journey and one big button', () => {
  it('shows "You are here" in the eight steps and ONE big button from the next action', async () => {
    const { navigate } = renderHome();
    expect(screen.getByRole('heading', { name: /^Hi Asha/ })).toBeInTheDocument();
    const journey = await screen.findByRole('region', { name: 'Your journey' });
    const steps = within(journey).getAllByRole('listitem');
    expect(steps.map((step) => step.textContent)).toEqual([
      'Sign in (done)',
      'Upload CV (done)',
      'Check details (done)',
      'Job wishes (done)',
      'Find jobs (done)',
      '6ApplyYou are here',
      '7Track',
      '8Outcome',
    ]);
    expect(steps[5]).toHaveAttribute('aria-current', 'step');
    expect(journey).toHaveTextContent('Step 6 of 8');

    expect(screen.getByRole('heading', { name: '8 jobs are ready for you' })).toBeInTheDocument();
    // One big button only (the outcome chips are small, not big).
    expect(document.querySelectorAll('.jaa-button--lg')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Start applying' }));
    expect(peekIntent('guided')).toBe(true);
    expect(navigate).toHaveBeenLastCalledWith('review-queue');
    expect(screen.getByText('You always check the answers before anything is sent.')).toBeInTheDocument();
  });

  it('counts outcomes ("3 interviews") and what was applied', async () => {
    renderHome();
    const results = await screen.findByRole('region', { name: 'Your results' });
    expect(
      within(results)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['5 applied', '2 heard back', '3 interviews', '1 offer']);
  });

  it('lists follow-ups with one-tap outcome buttons that record the outcome', async () => {
    const { navigate } = renderHome();
    const follow = await screen.findByRole('region', { name: 'Follow up?' });
    expect(follow).toHaveTextContent('IT Technician at Wide World Importers');
    expect(follow).toHaveTextContent('You applied 16 days ago');
    const group = within(follow).getByRole('group', { name: 'What happened?' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([
      'Heard back: IT Technician',
      'Interview: IT Technician',
      'Offer: IT Technician',
      'Rejected: IT Technician',
      'No reply: IT Technician',
      'Withdrew: IT Technician',
    ]);
    await userEvent.click(within(group).getByRole('button', { name: 'Interview: IT Technician' }));
    await waitFor(() => expect(api.to(`/v1/applications/${APP_ID}/outcome`)).toHaveLength(1));
    const put = api.to(`/v1/applications/${APP_ID}/outcome`)[0];
    expect(put?.method).toBe('PUT');
    expect(put?.body).toEqual({ outcome: 'interview' });
    // Home is loaded again, so the answered one leaves the list.
    await waitFor(() => expect(api.to('/v1/home').length).toBeGreaterThan(1));

    await userEvent.click(within(follow).getByRole('button', { name: '2 more in Applied' }));
    expect(navigate).toHaveBeenLastCalledWith('history');
  });

  it('the record_outcome button takes the user to the Follow up? list', async () => {
    answer = summary({ journeyStep: 'outcome', nextAction: action('record_outcome', 3) });
    renderHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Tell us what happened' }));
    expect(screen.getByRole('heading', { name: 'Follow up?' })).toHaveFocus();
  });

  it('opens one application directly when the server names it', async () => {
    answer = summary({ journeyStep: 'apply', nextAction: action('answer_questions', 1, APP_ID) });
    const { navigate } = renderHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Answer now' }));
    expect(peekQueueFocus()).toBe(APP_ID);
    expect(navigate).toHaveBeenLastCalledWith('review-queue');
  });

  it('shows the setup step at once while setup is unfinished', async () => {
    answer = summary({ journeyStep: 'upload_cv', nextAction: action('upload_cv') });
    const { navigate } = renderHome(nothing, null);
    expect(screen.getByRole('heading', { name: /^Hello/ })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Your journey' })).toHaveTextContent('Step 2 of 8');
    await userEvent.click(screen.getByRole('button', { name: 'Upload CV' }));
    expect(navigate).toHaveBeenCalledWith('review-cv');
  });

  it('says what to do when the next step cannot be loaded', async () => {
    answer = { nonsense: true };
    renderHome();
    expect(await screen.findByRole('heading', { name: 'Your next step could not be loaded' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('hides results and follow-ups for a fresh account', async () => {
    answer = summary({
      journeyStep: 'find_jobs',
      nextAction: action('start_search'),
      counters: counters(),
      outcomes: { heard_back: 0, interview: 0, offer: 0, rejected: 0, no_reply: 0, withdrew: 0 },
      followUps: { items: [], total: 0 },
    });
    const { navigate } = renderHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Find jobs' }));
    expect(navigate).toHaveBeenLastCalledWith('find-jobs');
    expect(screen.queryByRole('region', { name: 'Your results' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Follow up?' })).toBeNull();
  });
});

describe('Home helpers', () => {
  it('describeNextAction has a button and a target for every kind', () => {
    expect(describeNextAction(action('renew_auto_apply')).target).toEqual({
      kind: 'screen',
      screen: 'find-jobs',
      intent: 'auto-apply-consent',
    });
    expect(describeNextAction(action('set_job_wishes')).target).toEqual({
      kind: 'screen',
      screen: 'preferences',
    });
    expect(describeNextAction(action('resolve_unknown', 2)).button).toBe('Check 2 now');
    expect(describeNextAction(action('review_matches', 1)).title).toBe('1 new match for you');
    // The matches Home counts are shown in Jobs, also after "Reset" cleared that list.
    expect(describeNextAction(action('review_matches', 3)).target).toEqual({
      kind: 'screen',
      screen: 'find-jobs',
      intent: 'show-latest-search',
    });
    expect(describeNextAction(action('wait_for_drafts', 4)).title).toBe('Working on 4 applications');
  });

  it('setupPlan follows the setup steps', () => {
    expect(setupPlan(nothing)?.step).toBe('upload_cv');
    expect(setupPlan({ ...nothing, hasParsedCv: true, activeCvId: done.activeCvId })?.action.kind).toBe(
      'check_details',
    );
    expect(setupPlan(done)).toBeNull();
  });

  it('readCounters and readHomeSummary refuse answers of the wrong shape', () => {
    expect(readCounters(counters())).toBeDefined();
    expect(readCounters(null)).toBeUndefined();
    expect(readCounters({ search: null, applications: { ready: '1' } })).toBeUndefined();
    expect(readHomeSummary(summary())).toBeDefined();
    expect(readHomeSummary({ ...summary(), outcomes: {} })).toBeUndefined();
    expect(readHomeSummary({ ...summary(), followUps: null })).toBeUndefined();
  });

  it('firstName', () => {
    expect(firstName({ ...tokens('x').user, displayName: '  Asha  Verma ' })).toBe('Asha');
    expect(firstName({ ...tokens('x').user, displayName: null })).toBeNull();
  });

  it('setupSteps and setupHint follow the order of the steps', () => {
    expect(setupSteps(nothing).map((step) => step.state)).toEqual(['current', 'todo', 'todo']);
    expect(setupHint(nothing)).toBe('Upload your CV as a PDF or Word file.');
    const parsed = { ...nothing, hasParsedCv: true };
    expect(setupHint(parsed)).toBe('Press "Use this CV" to choose the CV we send.');
    const chosen = { ...parsed, activeCvId: done.activeCvId };
    expect(setupSteps(chosen).map((step) => step.state)).toEqual(['done', 'current', 'todo']);
    expect(setupHint(chosen)).toBe('Check what we read from your CV, then approve it.');
    expect(setupHint({ ...chosen, hasApprovedProfile: true })).toBe('Tell us what kind of job you want.');
    expect(setupHint(done)).toBeNull();
  });
});

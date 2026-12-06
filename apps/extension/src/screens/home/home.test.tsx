// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Counters, Me } from '@jaa/contracts';
import { installChromeMock } from '../../../test/chrome-mock';
import { apiError, installFakeApi, json, tokens, type FakeApi } from '../../../test/fake-api';
import { writeSession } from '../../lib/session-store';
import { clearQueryCache } from '../../state/query';
import { ShellContext, type ScreenId, type Shell } from '../../state/shell';
import { firstName, HomeScreen, isFreshStart, nextStep, readCounters, setupHint, setupSteps } from '.';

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
const SEARCH = { postingsFound: 14, uniqueMatches: 9, ready: 4, needsReview: 3, excluded: 2 };

let api: FakeApi;
let answer: unknown;

beforeEach(async () => {
  installChromeMock();
  await writeSession(tokens('home'));
  answer = counters({ ready: 1, needsReview: 2, confirmedSubmitted: 3, manuallyReported: 1 }, SEARCH);
  api = installFakeApi((request) =>
    request.url.pathname === '/v1/counters' ? json(200, answer) : apiError(404, 'not_found'),
  );
});
afterEach(() => clearQueryCache());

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

describe('Home dashboard', () => {
  it('greets by first name, offers one big action and shows four counters', async () => {
    const { navigate } = renderHome();

    expect(screen.getByRole('heading', { name: /^Hi Asha/ })).toBeInTheDocument();
    const tiles = screen.getByRole('group', { name: 'Job counts' });
    await waitFor(() => expect(tiles).toHaveTextContent('9 New matches'));
    expect(tiles).toHaveTextContent('1 Ready to apply');
    expect(tiles).toHaveTextContent('2 Waiting for you');
    expect(tiles).toHaveTextContent('4 Applied');
    expect(api.to('/v1/counters')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Find jobs' }));
    expect(navigate).toHaveBeenLastCalledWith('find-jobs');
    await userEvent.click(within(tiles).getByRole('button', { name: /Waiting for you/ }));
    expect(navigate).toHaveBeenLastCalledWith('review-queue');
    // The next step points at what needs the user.
    expect(screen.getByRole('heading', { name: '2 applications need you' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Answer now' }));
    expect(navigate).toHaveBeenLastCalledWith('review-queue');
    expect(screen.getByText('You always check the answers before anything is sent.')).toBeInTheDocument();
  });

  it('shows a friendly first step instead of four zeros for a new account', async () => {
    answer = counters();
    renderHome(done, null);
    expect(screen.getByRole('heading', { name: /^Hello/ })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'You are all set!' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Job counts' })).toBeNull();
  });

  it('keeps working when the counters cannot be loaded', async () => {
    answer = { nonsense: true };
    renderHome();
    expect(await screen.findByText('The numbers could not be loaded.')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Job counts' })).toHaveTextContent('Not known yet: New matches');
    expect(screen.getByRole('button', { name: 'Find jobs' })).toBeEnabled();
  });

  it('shows setup progress, not job numbers, while setup is unfinished', async () => {
    const { navigate } = renderHome(nothing);
    expect(screen.getByRole('heading', { name: 'Finish your setup' })).toBeInTheDocument();
    expect(screen.getByText('Upload your CV as a PDF or Word file.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Find jobs' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Continue setup' }));
    expect(navigate).toHaveBeenCalledWith('review-cv');
    expect(api.to('/v1/counters')).toHaveLength(0);
  });
});

describe('Home helpers', () => {
  it('nextStep picks the one thing that matters most', () => {
    expect(nextStep(counters({ needsReview: 1, ready: 3 })).title).toBe('1 application needs you');
    expect(nextStep(counters({ ready: 3 })).title).toBe('3 applications are ready');
    expect(nextStep(counters()).title).toBe('Run your first search');
    expect(nextStep(counters({}, SEARCH)).action?.screen).toBe('find-jobs');
    expect(nextStep(counters({}, { ...SEARCH, uniqueMatches: 0 })).title).toBe('All caught up');
  });

  it('readCounters refuses answers of the wrong shape', () => {
    expect(readCounters(counters())).toBeDefined();
    expect(readCounters(null)).toBeUndefined();
    expect(readCounters({ search: null, applications: { ready: '1' } })).toBeUndefined();
    expect(readCounters({ search: {}, applications: counters().applications })).toBeUndefined();
  });

  it('isFreshStart, firstName', () => {
    expect(isFreshStart(counters())).toBe(true);
    expect(isFreshStart(counters({ manuallyReported: 1 }))).toBe(false);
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
    expect(setupHint({ ...done, complete: false })).toBe(
      'A few details are still missing. Check your profile.',
    );
    expect(setupHint(done)).toBeNull();
  });
});

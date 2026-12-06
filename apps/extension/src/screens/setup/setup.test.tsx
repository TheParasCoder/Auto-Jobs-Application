// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Me, Preferences, ProfileState, Resume } from '@jaa/contracts';
import { installChromeMock } from '../../../test/chrome-mock';
import { apiError, installFakeApi, json, tokens, type FakeApi } from '../../../test/fake-api';
import { LiveRegion } from '../../components';
import { writeSession } from '../../lib/session-store';
import { clearQueryCache } from '../../state/query';
import { makeMe, renderInShell } from '../account/testing';
import { emptyProfile } from '../review-cv/profile-data';
import { HOME_PLACE, SetupScreen } from '.';

const CV_ID = '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11';

const resume = (overrides: Partial<Resume> = {}): Resume => ({
  id: CV_ID,
  versionNo: 1,
  filename: 'asha-verma-cv.pdf',
  type: 'pdf',
  sizeBytes: 182_000,
  status: 'parsed',
  statusReason: null,
  pageCount: 2,
  createdAt: '2026-12-01T08:00:00.000Z',
  parsedAt: '2026-12-01T08:00:20.000Z',
  isActive: true,
  actionable: { message: '', canFinishManually: false, canReplace: false },
  ...overrides,
});

function preferences(): Preferences {
  return {
    targetTitles: ['IT Support Engineer'],
    useSuggestedTitles: true,
    locations: [{ city: 'Dubai', country: 'AE' }],
    workModes: ['onsite'],
    employmentTypes: ['full_time'],
    relocation: { willing: 'no' },
    market: { country: 'AE', currency: 'AED' },
    routeFilter: 'all',
    rankingWeights: { skills: 35, title: 25, location: 20, experience: 15, compensation: 5 },
    hardRules: {
      compensationMinimum: false,
      locationRequired: false,
      workModeRequired: false,
      excludeCompanies: [],
      excludeKeywords: [],
      sponsorshipUnavailableIsDealBreaker: false,
    },
    sources: { boardIds: 'all' },
    autoApply: { perRunCap: 5, perDayCap: 10 },
  };
}

function draftProfile(): ProfileState {
  const data = emptyProfile();
  data.contact.fullName = {
    value: 'Asha Verma',
    confidence: 0.97,
    evidence: [],
    origin: 'extracted',
    confirmed: true,
  };
  data.experience = { suggestedTotalMonths: 93, snapshotDate: '2026-11-30', intervals: [], notCounted: [] };
  return {
    draft: {
      id: '3d6e3e88-9d3b-4d86-9a5d-9c9c8eac4f44',
      revisionNo: 1,
      status: 'draft',
      data,
      version: 2,
      basedOnCvAssetId: CV_ID,
      approvedAt: null,
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-01T08:00:00.000Z',
    },
    approved: null,
    activeCvId: CV_ID,
    pendingProposals: [],
  };
}

let resumes: Resume[];
let profile: ProfileState;
let api: FakeApi;

beforeEach(async () => {
  installChromeMock();
  await writeSession(tokens('g1'));
  resumes = [];
  profile = { draft: null, approved: null, activeCvId: null, pendingProposals: [] };
  api = installFakeApi((request) => {
    const { pathname } = request.url;
    if (pathname === '/v1/resumes') return json(200, { items: resumes });
    if (pathname === '/v1/profile' && request.method === 'GET') return json(200, profile);
    if (pathname === '/v1/profile/approve') return json(200, { ...profile.draft, status: 'approved' });
    if (pathname === '/v1/answers') return json(200, { items: [] });
    if (pathname === '/v1/preferences') return json(200, { data: preferences(), version: 2 });
    if (pathname === '/v1/questionnaire') return json(200, { complete: true, items: [] });
    if (pathname === '/v1/questionnaire/complete') return json(200, { complete: true, items: [] });
    if (pathname === '/v1/profile/suggested-titles') return json(200, { titles: [] });
    return apiError(404, 'not_found', 'Not found.');
  });
});
afterEach(() => clearQueryCache());

const onboarding = (patch: Partial<Me['onboarding']>): Me => makeMe(patch);

describe('Setup wizard', () => {
  it('a new user starts at step 1 with a progress bar and one big drop zone', async () => {
    renderInShell(<SetupScreen />);

    expect(screen.getByRole('heading', { level: 2, name: 'Set up your profile' })).toBeInTheDocument();
    expect(screen.getByText(/^Step 1 of 3\./)).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: 'Setup progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByRole('button', { name: /Upload CV/ })).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('heading', { level: 3, name: 'Upload your CV' })).toBeInTheDocument();
    expect(await screen.findByText('Choose your CV')).toBeInTheDocument();
  });

  it('the steps are buttons: step 2 opens here, step 3 is the wishes place', async () => {
    const { shell } = renderInShell(<SetupScreen />);

    await userEvent.click(screen.getByRole('button', { name: /Check your details/ }));
    expect(screen.getByRole('heading', { level: 3, name: 'Check your details' })).toHaveFocus();
    expect(screen.getByRole('button', { name: /Check your details/ })).toHaveAttribute(
      'aria-current',
      'step',
    );
    expect(await screen.findByRole('heading', { name: 'No details yet' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Your job wishes/ }));
    expect(shell.navigate).toHaveBeenCalledWith('preferences');
  });

  it('"No CV? Fill in by hand" goes to step 2 with empty cards to fill', async () => {
    renderInShell(
      <>
        <SetupScreen />
        <LiveRegion />
      </>,
    );

    await userEvent.click(await screen.findByRole('button', { name: 'No CV? Fill in by hand' }));
    expect(screen.getByRole('heading', { level: 3, name: 'Check your details' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Add job' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'About you' })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('live-region')).toHaveTextContent('Fill in your details by hand.'),
    );
  });

  it('moves on to step 2 by itself once the CV is read and chosen', async () => {
    const harness = renderInShell(
      <>
        <SetupScreen />
        <LiveRegion />
      </>,
    );
    await screen.findByText('Choose your CV');

    resumes = [resume()];
    profile = draftProfile();
    harness.setShell({ me: onboarding({ hasParsedCv: true, activeCvId: CV_ID }) });

    expect(await screen.findByRole('heading', { level: 3, name: 'Check your details' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Setup progress' })).toHaveAttribute('aria-valuenow', '1');
    await waitFor(() =>
      expect(screen.getByTestId('live-region')).toHaveTextContent('Step 2: check your details.'),
    );
  });

  it('opens on step 2 when only the check is missing, and "Looks good" leads to step 3', async () => {
    resumes = [resume()];
    profile = draftProfile();
    const { shell } = renderInShell(<SetupScreen />, {
      me: onboarding({ hasParsedCv: true, activeCvId: CV_ID }),
    });

    expect(screen.getByRole('heading', { level: 3, name: 'Check your details' })).toBeInTheDocument();
    expect(screen.getByText(/^Step 2 of 3\./)).toBeInTheDocument();
    const question = (await screen.findByRole('heading', { name: 'Your work experience' })).closest(
      '.jaa-card',
    ) as HTMLElement;
    expect(question).toHaveTextContent('About 7 years 9 months – is that right?');
    await userEvent.click(within(question).getByRole('button', { name: 'Yes' }));
    await userEvent.click(screen.getByRole('button', { name: 'Looks good' }));

    await waitFor(() => expect(api.to('/v1/profile/approve')).toHaveLength(1));
    expect(api.to('/v1/profile/approve')[0]?.body).toEqual({ expectedVersion: 2, confirmedTotalMonths: 93 });
    await waitFor(() => expect(shell.navigate).toHaveBeenCalledWith('preferences'));
    expect(shell.refreshMe).toHaveBeenCalled();
  });

  it('step 3: "Save and finish" completes setup and lands on Home with a cheer', async () => {
    const me = onboarding({ hasParsedCv: true, activeCvId: CV_ID, hasApprovedProfile: true });
    const harness = renderInShell(
      <>
        <SetupScreen />
        <LiveRegion />
      </>,
      { me, screen: 'preferences' },
    );

    expect(screen.getByRole('heading', { level: 3, name: 'Your job wishes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Your job wishes/ })).toHaveAttribute('aria-current', 'step');
    await userEvent.click(await screen.findByRole('button', { name: 'Save and finish' }));

    await waitFor(() => expect(api.to('/v1/questionnaire/complete')).toHaveLength(1));
    await waitFor(() => expect(harness.shell.refreshMe).toHaveBeenCalled());
    expect(harness.shell.navigate).not.toHaveBeenCalledWith(HOME_PLACE);

    // The shell reloads `me`; once the server says setup is complete, Home opens.
    harness.setShell({
      me: { ...me, onboarding: { ...me.onboarding, questionnaireComplete: true, complete: true } },
    });
    await waitFor(() => expect(harness.shell.navigate).toHaveBeenCalledWith(HOME_PLACE));
    expect(HOME_PLACE).toBe('home');
    await waitFor(() => expect(screen.getByTestId('live-region')).toHaveTextContent('You are all set!'));
  });

  it('after setup it is the place to change things, with every step done', () => {
    resumes = [resume()];
    renderInShell(<SetupScreen />, {
      me: onboarding({
        hasParsedCv: true,
        activeCvId: CV_ID,
        hasApprovedProfile: true,
        questionnaireComplete: true,
        complete: true,
      }),
    });

    expect(screen.getByRole('heading', { level: 2, name: 'Your profile' })).toBeInTheDocument();
    expect(screen.getByText('All set. You can change things any time.')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Setup progress' })).toHaveAttribute('aria-valuenow', '3');
    expect(screen.getByRole('heading', { level: 3, name: 'Check your details' })).toBeInTheDocument();
  });
});

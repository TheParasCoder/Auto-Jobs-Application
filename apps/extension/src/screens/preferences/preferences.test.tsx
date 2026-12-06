// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AnswerInput,
  AnswerRecord,
  Preferences,
  PreferencesDocument,
  ProfileState,
  QuestionnaireStatus,
} from '@jaa/contracts';
import { installChromeMock } from '../../../test/chrome-mock';
import { apiError, installFakeApi, json, tokens, type FakeApi, type Handler } from '../../../test/fake-api';
import { writeSession } from '../../lib/session-store';
import { clearQueryCache } from '../../state/query';
import { makeMe, renderInShell } from '../account/testing';
import { emptyProfile } from '../review-cv/profile-data';
import { PreferencesScreen, WishesStep } from '.';
import { describeAnswer, moneyDraft, parseDuration, parseMoneyDraft } from './answers';
import { expiresAtFromDate } from './choice';
import { countryName } from './countries';
import { describeMoney, questionnaireItemText, unitSummary } from './labels';
import { rightsChoiceOf } from './wishes';

const AE = countryName('AE');
const IN = countryName('IN');

function defaults(): Preferences {
  return {
    targetTitles: [],
    useSuggestedTitles: true,
    locations: [],
    workModes: [],
    employmentTypes: [],
    relocation: { willing: 'unknown' },
    market: { country: null, currency: null },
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

function profileState(): ProfileState {
  const data = emptyProfile();
  data.skills = [
    {
      id: 'skill-1',
      origin: 'extracted',
      confirmed: true,
      confidence: 0.9,
      evidence: [],
      skillId: 'fortinet',
      label: 'Fortinet',
    },
  ];
  data.experience = { suggestedTotalMonths: 74, snapshotDate: '2026-11-30', intervals: [], notCounted: [] };
  return {
    draft: null,
    approved: {
      id: '3d6e3e88-9d3b-4d86-9a5d-9c9c8eac4f44',
      revisionNo: 1,
      status: 'approved',
      data,
      version: 1,
      basedOnCvAssetId: null,
      approvedAt: '2026-12-01T09:00:00.000Z',
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-01T09:00:00.000Z',
    },
    activeCvId: null,
    pendingProposals: [],
  };
}

const ANSWER_IDS = [
  '4e7f4f99-ae4c-4e97-8b6e-adad9fbd5a55',
  '5f8a5aaa-bf5d-4fa8-9c7f-bebeafce6b66',
  '6a9b6bbb-ca6e-4ab9-8d8a-cfcfbadf7c77',
  '7bac7ccc-db7f-4bca-9e9b-dadacbea8d88',
];

interface Backend {
  preferences: PreferencesDocument;
  answers: AnswerRecord[];
  status: QuestionnaireStatus;
  overrides: Map<string, Handler>;
}

let backend: Backend;
let api: FakeApi;

const route: Handler = (request) => {
  const { pathname } = request.url;
  const override = backend.overrides.get(`${request.method} ${pathname}`);
  if (override !== undefined) return override(request);
  if (pathname === '/v1/preferences' && request.method === 'GET') return json(200, backend.preferences);
  if (pathname === '/v1/preferences' && request.method === 'PUT') {
    const body = request.body as { data: Preferences };
    backend.preferences = { data: body.data, version: backend.preferences.version + 1 };
    return json(200, backend.preferences);
  }
  if (pathname === '/v1/answers' && request.method === 'GET') return json(200, { items: backend.answers });
  if (pathname === '/v1/answers' && request.method === 'PUT') {
    const input = request.body as AnswerInput;
    const record = {
      ...input,
      id: ANSWER_IDS[backend.answers.length % ANSWER_IDS.length],
      source: 'user',
      approvedAt: '2026-12-06T10:00:00.000Z',
    } as AnswerRecord;
    backend.answers = [
      ...backend.answers.filter(
        (other) => other.key !== input.key || JSON.stringify(other.scope) !== JSON.stringify(input.scope),
      ),
      record,
    ];
    return json(200, record);
  }
  if (pathname.startsWith('/v1/answers/') && request.method === 'DELETE') {
    backend.answers = backend.answers.filter((record) => !pathname.endsWith(record.id));
    return new Response(null, { status: 204 });
  }
  if (pathname === '/v1/questionnaire') return json(200, backend.status);
  if (pathname === '/v1/questionnaire/complete') return json(200, { ...backend.status, complete: true });
  if (pathname === '/v1/profile') return json(200, profileState());
  if (pathname === '/v1/profile/suggested-titles') {
    return json(200, { titles: [{ title: 'IT Support Engineer', reason: 'Your most recent role' }] });
  }
  return apiError(404, 'not_found', 'Not found.');
};

beforeEach(async () => {
  installChromeMock();
  await writeSession(tokens('g1'));
  backend = {
    preferences: { data: defaults(), version: 0 },
    answers: [],
    status: {
      complete: false,
      items: [
        { id: 'target_titles', required: true, satisfied: true, state: 'answered' },
        { id: 'target_locations', required: true, satisfied: false, state: 'missing' },
        { id: 'relocation:AE:Dubai', required: true, satisfied: false, state: 'missing' },
        { id: 'compensation_expected', required: true, satisfied: false, state: 'missing' },
        { id: 'compensation_current', required: false, satisfied: false, state: 'missing' },
        { id: 'work_authorization:AE', required: true, satisfied: false, state: 'missing' },
      ],
    },
    overrides: new Map(),
  };
  api = installFakeApi(route);
});
afterEach(() => clearQueryCache());

const ready = (): Promise<HTMLElement> => screen.findByRole('heading', { name: 'What job do you want?' });
const finishButton = (): HTMLElement => screen.getByRole('button', { name: 'Save and finish' });
const puts = (path: string): unknown[] =>
  api
    .to(path)
    .filter((request) => request.method === 'PUT')
    .map((request) => request.body);
const withPreferences = (patch: Partial<Preferences>, version = 3): void => {
  backend.preferences = { data: { ...defaults(), ...patch }, version };
};
const group = (name: string): HTMLElement => screen.getByRole('group', { name });
const toggle = (groupName: string, option: string): Promise<void> =>
  userEvent.click(within(group(groupName)).getByRole('button', { name: new RegExp(`^(✓)?\\s*${option}$`) }));
const answer = (record: Partial<AnswerRecord> & Pick<AnswerRecord, 'key'>, index = 0): AnswerRecord =>
  ({
    id: ANSWER_IDS[index],
    scope: {},
    state: 'answered',
    value: null,
    source: 'user',
    reusePermission: 'always',
    approvedAt: '2026-12-01T09:00:00.000Z',
    expiresAt: null,
    ...record,
  }) as AnswerRecord;

describe('Your job wishes: states', () => {
  it('loading, then simple cards and one big "Save and finish"', async () => {
    renderInShell(<PreferencesScreen />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading your job wishes');

    await ready();
    for (const name of [
      'Where do you want to work?',
      'How do you want to work?',
      'Expected salary',
      'When can you start?',
      'Would you move for a job?',
      'Can you work there?',
    ]) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    }
    expect(finishButton()).toBeEnabled();
    // The advanced parts wait behind "More options".
    expect(screen.getByText('More options').closest('details')).not.toHaveAttribute('open');
  });

  it('error: shows the message of the error envelope and retries', async () => {
    backend.overrides.set('GET /v1/preferences', () =>
      apiError(503, 'service_unavailable', 'The database is restarting.'),
    );
    renderInShell(<PreferencesScreen />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your job wishes could not be loaded');
    expect(alert).toHaveTextContent('The database is restarting.');

    backend.overrides.clear();
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await ready()).toBeInTheDocument();
  });

  it('offline: everything that writes is disabled, loaded choices stay visible', async () => {
    withPreferences({ locations: [{ city: 'Dubai', country: 'AE' }], workModes: ['remote'] });
    const harness = renderInShell(<PreferencesScreen />);
    await ready();

    harness.setShell({ online: false });

    expect(screen.getByText('You are offline. You can look, but saving is off.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Job titles' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add place' })).toBeDisabled();
    expect(screen.getByRole('button', { name: `Remove Dubai, ${AE}` })).toBeDisabled();
    expect(within(group('Work style')).getByRole('button', { name: /Remote/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(group('Work style')).getByRole('button', { name: /Remote/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save salary' })).toBeDisabled();
    expect(finishButton()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save total experience' })).toBeDisabled();
  });
});

describe('Your job wishes: what, where and how', () => {
  it('title chips work with the keyboard: Enter adds, Backspace and Remove take away', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    const box = screen.getByRole('textbox', { name: 'Job titles' });

    await userEvent.type(box, 'IT Support Engineer{Enter}');
    await userEvent.type(box, 'Network Engineer{Enter}');
    const chips = screen.getByRole('list', { name: 'Job titles: current entries' });
    expect(within(chips).getAllByRole('listitem')).toHaveLength(2);
    expect(box).toHaveValue('');

    await userEvent.type(box, 'it support engineer{Enter}');
    expect(screen.getByText('"it support engineer" is already in the list.')).toBeInTheDocument();
    expect(within(chips).getAllByRole('listitem')).toHaveLength(2);
    await userEvent.clear(box);

    await userEvent.keyboard('{Backspace}');
    expect(within(chips).getAllByRole('listitem')).toHaveLength(1);
    expect(within(chips).queryByText('Network Engineer')).toBeNull();

    const remove = within(chips).getByRole('button', { name: 'Remove IT Support Engineer' });
    remove.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.queryByRole('list', { name: 'Job titles: current entries' })).toBeNull();
    expect(box).toHaveFocus();
  });

  it('offers titles from the CV to tap, with their reason', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();

    const idea = await screen.findByRole('button', { name: 'Add IT Support Engineer' });
    expect(idea).toHaveAttribute('title', 'Your most recent role');
    await userEvent.click(idea);
    expect(
      within(screen.getByRole('list', { name: 'Job titles: current entries' })).getByText(
        'IT Support Engineer',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add IT Support Engineer' })).toBeNull();
    expect(screen.getByText('You have changes that are not saved yet.')).toBeInTheDocument();
  });

  it('"Save and finish" saves one preferences document, then completes the questionnaire', async () => {
    backend.status = { complete: true, items: [] };
    const onFinished = vi.fn();
    const { shell } = renderInShell(<WishesStep onFinished={onFinished} />);
    await ready();

    await userEvent.type(screen.getByRole('textbox', { name: 'Job titles' }), 'AV Engineer{Enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Add place' }));
    expect(screen.getByText('Choose the country first.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Country' }), 'AE');
    await userEvent.type(screen.getByRole('textbox', { name: 'City (optional)' }), 'Dubai');
    await userEvent.click(screen.getByRole('button', { name: 'Add place' }));
    expect(screen.getByRole('list', { name: 'Places you chose' })).toHaveTextContent(`Dubai, ${AE}`);
    await toggle('Work style', 'On-site');
    await toggle('Work style', 'Hybrid');
    expect(within(group('Work style')).getByRole('button', { name: /Hybrid/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await toggle('Job type', 'Full-time');
    await toggle('Would you move to another city or country?', 'Maybe');

    await userEvent.click(finishButton());

    await waitFor(() => expect(puts('/v1/preferences')).toHaveLength(1));
    expect(puts('/v1/preferences')[0]).toEqual({
      expectedVersion: null,
      data: {
        ...defaults(),
        targetTitles: ['AV Engineer'],
        locations: [{ city: 'Dubai', country: 'AE' }],
        // In the order of the options, whatever the order of the taps.
        workModes: ['hybrid', 'onsite'],
        employmentTypes: ['full_time'],
        relocation: { willing: 'conditional' },
      },
    });
    await waitFor(() => expect(api.to('/v1/questionnaire/complete')).toHaveLength(1));
    expect(api.to('/v1/questionnaire/complete')[0]?.method).toBe('POST');
    await waitFor(() => expect(onFinished).toHaveBeenCalled());
    expect(shell.refreshMe).toHaveBeenCalled();
  });

  it('shows the server message when the job wishes are refused, and does not complete', async () => {
    backend.overrides.set('PUT /v1/preferences', () =>
      apiError(409, 'version_conflict', 'Your preferences were changed in another window.'),
    );
    renderInShell(<PreferencesScreen />);
    await ready();

    await toggle('Work style', 'Remote');
    await userEvent.click(finishButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your preferences were changed in another window.',
    );
    expect(screen.getByText('Your job wishes were not saved')).toBeInTheDocument();
    expect(screen.getByText('You have changes that are not saved yet.')).toBeInTheDocument();
    expect(api.to('/v1/questionnaire/complete')).toHaveLength(0);
  });

  it('lists what is still needed in plain words, and each item jumps to its card', async () => {
    backend.overrides.set('POST /v1/questionnaire/complete', () =>
      apiError(409, 'onboarding_incomplete', 'Expected pay is still missing.'),
    );
    renderInShell(<PreferencesScreen />);
    await ready();

    await userEvent.click(finishButton());

    const needed = cardOf(await screen.findByRole('heading', { name: 'Almost there! Still needed:' }));
    expect(
      within(needed)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Where you want to work',
      `Moving to Dubai, ${AE}`,
      'Expected salary',
      `Can you work in ${AE}?`,
    ]);
    // Nothing changed, so nothing was saved; the questionnaire was still asked.
    expect(puts('/v1/preferences')).toHaveLength(0);

    await userEvent.click(within(needed).getByRole('button', { name: 'Expected salary' }));
    expect(screen.getByRole('heading', { name: 'Expected salary' })).toHaveFocus();
  });

  it('shows the server message when completing fails and nothing is listed', async () => {
    backend.status = { complete: false, items: [] };
    backend.overrides.set('POST /v1/questionnaire/complete', () =>
      apiError(409, 'onboarding_incomplete', 'Your profile is not approved yet.'),
    );
    renderInShell(<PreferencesScreen />);
    await ready();

    await userEvent.click(finishButton());
    expect(await screen.findByText('Not finished yet')).toBeInTheDocument();
    expect(screen.getByText('Your profile is not approved yet.')).toBeInTheDocument();
  });

  it('once complete: "Find jobs" when nothing changed, "Save changes" sends the stored version', async () => {
    withPreferences({ targetTitles: ['AV Engineer'] }, 3);
    const { shell } = renderInShell(<PreferencesScreen />, {
      me: makeMe({ hasApprovedProfile: true, questionnaireComplete: true, complete: true }),
    });
    await ready();

    expect(screen.getByText('Your job wishes are saved.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save and finish' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Find jobs' }));
    expect(shell.navigate).toHaveBeenCalledWith('find-jobs');

    await toggle('Work style', 'Remote');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(puts('/v1/preferences')).toHaveLength(1));
    expect(puts('/v1/preferences')[0]).toMatchObject({ expectedVersion: 3, data: { workModes: ['remote'] } });
    expect(api.to('/v1/questionnaire/complete')).toHaveLength(0);
  });
});

const cardOf = (heading: HTMLElement): HTMLElement => heading.closest('.jaa-card') as HTMLElement;

describe('Your job wishes: quick answers', () => {
  it('expected salary is one row: amount, currency, per month or year', async () => {
    withPreferences({ market: { country: 'AE', currency: 'AED' } });
    renderInShell(<PreferencesScreen />);
    await ready();
    const card = cardOf(screen.getByRole('heading', { name: 'Expected salary' }));

    expect(within(card).getByRole('combobox', { name: 'Currency' })).toHaveValue('AED');
    await userEvent.click(within(card).getByRole('button', { name: 'Save salary' }));
    expect(within(card).getByText('Enter the amount as a number, like 15000.')).toBeInTheDocument();
    expect(puts('/v1/answers')).toHaveLength(0);

    await userEvent.type(within(card).getByRole('spinbutton', { name: 'Amount' }), '15000');
    await userEvent.click(within(card).getByRole('button', { name: /Per year/ }));
    await userEvent.click(within(card).getByRole('button', { name: 'Save salary' }));

    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(1));
    expect(puts('/v1/answers')[0]).toEqual({
      key: 'compensation.expected',
      scope: {},
      state: 'answered',
      value: {
        money: {
          type: 'amount',
          amount: 15000,
          currency: 'AED',
          period: 'year',
          basis: 'gross',
          component: 'total',
        },
        allowPeriodConversion: false,
      },
      reusePermission: 'always',
      expiresAt: null,
    });
    expect(await within(card).findByRole('status')).toHaveTextContent(/Saved AED\s15,000/);
  });

  it('notice period is one tap, and the start date follows it unless it was answered', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();

    await toggle('Notice period', '1 month');
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(2));
    expect(puts('/v1/answers')).toEqual([
      {
        key: 'notice_period',
        scope: {},
        state: 'answered',
        value: { days: 30 },
        reusePermission: 'always',
        expiresAt: null,
      },
      {
        key: 'earliest_start',
        scope: {},
        state: 'answered',
        value: { afterNoticePeriod: true },
        reusePermission: 'always',
        expiresAt: null,
      },
    ]);
    await waitFor(() =>
      expect(within(group('Notice period')).getByRole('button', { name: /1 month/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    );
    expect(screen.getByText(/You can start when your notice ends/)).toBeInTheDocument();

    await toggle('Notice period', 'Immediate');
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(3));
    expect(puts('/v1/answers')[2]).toMatchObject({ key: 'notice_period', value: { days: 0 } });
  });

  it('moving: a yes or no per place you picked that is not your home', async () => {
    withPreferences({ locations: [{ city: 'Dubai', country: 'AE' }] });
    renderInShell(<PreferencesScreen />);
    await ready();
    expect(screen.queryByRole('group', { name: `Move to Dubai, ${AE}?` })).toBeNull();

    await toggle('Would you move to another city or country?', 'Yes');
    await toggle(`Move to Dubai, ${AE}?`, 'Yes');

    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(1));
    expect(puts('/v1/answers')[0]).toEqual({
      key: 'relocation',
      scope: { country: 'AE', city: 'Dubai' },
      state: 'answered',
      value: { answer: 'yes', conditions: null },
      reusePermission: 'always',
      expiresAt: null,
    });
  });

  it('right to work: one question per country, saved as the two answers forms ask for', async () => {
    withPreferences({
      locations: [
        { city: 'Dubai', country: 'AE' },
        { city: null, country: 'IN' },
      ],
    });
    renderInShell(<PreferencesScreen />);
    await ready();

    expect(group(`Can you work in ${AE}?`)).toBeInTheDocument();
    await toggle(`Can you work in ${IN}?`, 'I need a visa');
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(2));
    expect(puts('/v1/answers')).toEqual([
      {
        key: 'work_authorization',
        scope: { country: 'IN' },
        state: 'answered',
        value: { answer: 'no', detail: null },
        reusePermission: 'always',
        expiresAt: null,
      },
      {
        key: 'sponsorship_required',
        scope: { country: 'IN' },
        state: 'answered',
        value: { answer: 'yes' },
        reusePermission: 'always',
        expiresAt: null,
      },
    ]);

    await toggle(`Can you work in ${AE}?`, 'Not sure');
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(4));
    expect(puts('/v1/answers').slice(2)).toMatchObject([
      { key: 'work_authorization', scope: { country: 'AE' }, state: 'unknown', value: null },
      { key: 'sponsorship_required', scope: { country: 'AE' }, state: 'unknown', value: null },
    ]);
  });

  it('shows the server message when a quick answer is refused', async () => {
    backend.overrides.set('PUT /v1/answers', () =>
      apiError(400, 'validation_failed', 'The answer could not be stored. Check it and try again.'),
    );
    renderInShell(<PreferencesScreen />);
    await ready();

    await toggle('Notice period', '2 months');
    const card = cardOf(screen.getByRole('heading', { name: 'When can you start?' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent('The answer could not be stored.');
  });
});

describe('Your job wishes: More options', () => {
  it('moving in detail: "It depends" needs its conditions', async () => {
    withPreferences({ locations: [{ city: 'Dubai', country: 'AE' }], relocation: { willing: 'yes' } });
    renderInShell(<PreferencesScreen />);
    await ready();

    const card = screen.getByRole('region', { name: `Moving to Dubai, ${AE}` });
    expect(card).toHaveTextContent('Not answered');
    await userEvent.click(within(card).getByRole('button', { name: /^Save/ }));
    expect(within(card).getByText('Choose one of the options.')).toBeInTheDocument();

    await userEvent.click(within(card).getByRole('radio', { name: 'It depends' }));
    await userEvent.click(within(card).getByRole('button', { name: /^Save/ }));
    expect(within(card).getByText('Say what it depends on.')).toBeInTheDocument();
    expect(puts('/v1/answers')).toHaveLength(0);

    await userEvent.type(
      within(card).getByRole('textbox', { name: /What it depends on/ }),
      'Only with family visa support',
    );
    await userEvent.click(within(card).getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(1));
    expect(puts('/v1/answers')[0]).toEqual({
      key: 'relocation',
      scope: { country: 'AE', city: 'Dubai' },
      state: 'answered',
      value: { answer: 'conditional', conditions: 'Only with family visa support' },
      reusePermission: 'always',
      expiresAt: null,
    });
    const saved = screen.getByRole('region', { name: `Moving to Dubai, ${AE}` });
    await waitFor(() => expect(saved).toHaveTextContent('Saved: It depends: Only with family visa support'));
  });

  it('expected salary in detail needs every unit, shows them next to the amount, and saves them all', async () => {
    withPreferences({ market: { country: 'AE', currency: 'AED' } });
    renderInShell(<PreferencesScreen />);
    await ready();

    const subject = 'Expected salary in detail';
    expect(screen.getByRole('combobox', { name: `${subject} applies to` })).toHaveValue('AE');
    const amount = screen.getByRole('spinbutton', { name: new RegExp(`${subject}: amount`) });
    expect(screen.getByRole('textbox', { name: new RegExp(`${subject}: currency code`) })).toHaveValue('AED');
    await userEvent.type(amount, '15000');
    const save = screen.getByRole('button', { name: 'Save expected salary in detail' });
    await userEvent.click(save);

    expect(screen.getByText('Choose the pay period.')).toBeInTheDocument();
    expect(screen.getByText('Choose gross or net.')).toBeInTheDocument();
    expect(screen.getByText('Choose base pay or total package.')).toBeInTheDocument();
    expect(puts('/v1/answers')).toHaveLength(0);

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: new RegExp(`${subject}: pay period`) }),
      'month',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: new RegExp(`${subject}: gross or net`) }),
      'gross',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: new RegExp(`${subject}: base or total`) }),
      'base',
    );
    expect(screen.getByText('Units: AED per month, gross, base')).toBeInTheDocument();
    expect(amount).toHaveAccessibleDescription(expect.stringContaining('AED per month, gross, base'));
    await userEvent.click(
      screen.getByRole('checkbox', { name: new RegExp(`${subject}: may we turn monthly into yearly`) }),
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'When to use your expected salary in detail' }),
      'ask_each_time',
    );
    fireEvent.change(screen.getByLabelText('expected salary in detail: expires on (optional)'), {
      target: { value: '2027-06-30' },
    });
    await userEvent.click(save);

    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(1));
    expect(puts('/v1/answers')[0]).toEqual({
      key: 'compensation.expected',
      scope: { country: 'AE' },
      state: 'answered',
      value: {
        money: {
          type: 'amount',
          amount: 15000,
          currency: 'AED',
          period: 'month',
          basis: 'gross',
          component: 'base',
        },
        allowPeriodConversion: true,
      },
      reusePermission: 'ask_each_time',
      expiresAt: '2027-06-30T23:59:59.000Z',
    });
  });

  it('a range for another country: lowest must not exceed highest, and the scope follows the choice', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    const subject = 'Expected salary in detail';

    await userEvent.selectOptions(screen.getByRole('combobox', { name: `${subject} applies to` }), 'IN');
    const kind = screen.getByRole('group', { name: `${subject}: one amount or a range` });
    await userEvent.click(within(kind).getByRole('radio', { name: 'A range (lowest to highest)' }));
    await userEvent.type(
      screen.getByRole('spinbutton', { name: new RegExp(`${subject}: lowest amount`) }),
      '2200000',
    );
    const highest = screen.getByRole('spinbutton', { name: new RegExp(`${subject}: highest amount`) });
    await userEvent.type(highest, '1800000');
    await userEvent.type(
      screen.getByRole('textbox', { name: new RegExp(`${subject}: currency code`) }),
      'inr',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: new RegExp(`${subject}: pay period`) }),
      'year',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: new RegExp(`${subject}: gross or net`) }),
      'gross',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: new RegExp(`${subject}: base or total`) }),
      'total',
    );
    const save = screen.getByRole('button', { name: 'Save expected salary in detail' });
    await userEvent.click(save);
    expect(screen.getByText('The highest amount is below the lowest.')).toBeInTheDocument();

    await userEvent.clear(highest);
    await userEvent.type(highest, '2400000');
    await userEvent.click(save);

    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(1));
    expect(puts('/v1/answers')[0]).toMatchObject({
      key: 'compensation.expected',
      scope: { country: 'IN' },
      value: {
        money: {
          type: 'range',
          min: 2200000,
          max: 2400000,
          currency: 'INR',
          period: 'year',
          component: 'total',
        },
        allowPeriodConversion: false,
      },
    });
    expect(await screen.findByRole('heading', { name: `${subject} for ${IN}` })).toBeInTheDocument();
  });

  it('current salary is optional and can be withheld, then removed', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();

    const card = screen.getByRole('region', { name: 'Current salary' });
    expect(card).toHaveTextContent('Optional');
    const how = within(card).getByRole('group', { name: 'Current salary: your answer' });
    await userEvent.click(within(how).getByRole('radio', { name: 'Prefer not to say' }));
    expect(within(card).queryByRole('spinbutton', { name: /Current salary: amount/ })).toBeNull();
    await userEvent.click(within(card).getByRole('button', { name: 'Save current salary' }));

    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(1));
    expect(puts('/v1/answers')[0]).toEqual({
      key: 'compensation.current',
      scope: {},
      state: 'prefer_not_to_say',
      value: null,
      reusePermission: 'always',
      expiresAt: null,
    });
    expect(await screen.findByText('Saved: prefer not to say')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Remove saved current salary' }));
    await waitFor(() => expect(api.to(`/v1/answers/${ANSWER_IDS[0]}`)).toHaveLength(1));
    expect(api.to(`/v1/answers/${ANSWER_IDS[0]}`)[0]?.method).toBe('DELETE');
  });

  it('total experience takes the CV suggestion only when asked; skill experience is separate', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();

    const years = screen.getByRole('spinbutton', { name: 'Total experience: years' });
    expect(years).toHaveValue(null);
    await userEvent.click(screen.getByRole('button', { name: 'Save total experience' }));
    expect(screen.getByText('Enter years, months, or both.')).toBeInTheDocument();

    await userEvent.click(await screen.findByRole('button', { name: 'Use the CV suggestion' }));
    expect(years).toHaveValue(6);
    expect(screen.getByRole('spinbutton', { name: 'Total experience: months' })).toHaveValue(2);
    await userEvent.click(screen.getByRole('button', { name: 'Save total experience' }));
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(1));
    expect(puts('/v1/answers')[0]).toMatchObject({
      key: 'experience.total',
      scope: {},
      state: 'answered',
      value: { months: 74 },
    });

    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Skill' }), 'fortinet');
    await userEvent.click(
      within(screen.getByRole('region', { name: /Experience per skill/ })).getByRole('button', {
        name: 'Add',
      }),
    );
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Fortinet experience: years' }), '2');
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Fortinet experience: months' }), '6');
    await userEvent.click(screen.getByRole('button', { name: 'Save Fortinet experience' }));
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(2));
    expect(puts('/v1/answers')[1]).toMatchObject({
      key: 'experience.skill',
      scope: { skillId: 'fortinet' },
      value: { months: 30 },
    });
  });

  it('earliest start, with the server message when a save fails', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    const card = screen.getByRole('region', { name: 'Earliest start' });

    await userEvent.click(within(card).getByRole('button', { name: 'Save earliest start' }));
    expect(within(card).getByText('Choose one of the two options.')).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('radio', { name: 'When my notice period ends' }));
    backend.overrides.set('PUT /v1/answers', () =>
      apiError(400, 'validation_failed', 'The answer could not be stored. Check it and try again.'),
    );
    await userEvent.click(within(card).getByRole('button', { name: 'Save earliest start' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent(
      'The answer could not be stored. Check it and try again.',
    );

    backend.overrides.clear();
    await userEvent.click(within(card).getByRole('button', { name: 'Save earliest start' }));
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(2));
    expect(puts('/v1/answers')[1]).toMatchObject({
      key: 'earliest_start',
      state: 'answered',
      value: { afterNoticePeriod: true },
    });
  });

  it('work permits in detail: five states per country, with an optional note', async () => {
    withPreferences({
      locations: [
        { city: 'Dubai', country: 'AE' },
        { city: null, country: 'IN' },
      ],
    });
    renderInShell(<PreferencesScreen />);
    await ready();

    const authorization = screen.getByRole('group', { name: `Are you authorized to work in ${AE}?` });
    expect(
      within(authorization)
        .getAllByRole('radio')
        .map((radio) => radio.parentElement?.textContent),
    ).toEqual(['Yes', 'No', 'It depends', 'Prefer not to say', 'Not sure yet']);
    expect(screen.getByRole('group', { name: `Are you authorized to work in ${IN}?` })).toBeInTheDocument();

    await userEvent.click(within(authorization).getByRole('radio', { name: 'Yes' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: `Details for ${AE} (optional)` }),
      'Employment visa',
    );
    await userEvent.click(screen.getByRole('button', { name: `Save right to work in ${AE}` }));
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(1));
    expect(puts('/v1/answers')[0]).toEqual({
      key: 'work_authorization',
      scope: { country: 'AE' },
      state: 'answered',
      value: { answer: 'yes', detail: 'Employment visa' },
      reusePermission: 'always',
      expiresAt: null,
    });

    const sponsorship = screen.getByRole('group', { name: `Do you need a visa sponsor to work in ${IN}?` });
    await userEvent.click(within(sponsorship).getByRole('radio', { name: 'Prefer not to say' }));
    await userEvent.click(screen.getByRole('button', { name: `Save visa sponsor need for ${IN}` }));
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(2));
    expect(puts('/v1/answers')[1]).toMatchObject({
      key: 'sponsorship_required',
      scope: { country: 'IN' },
      state: 'prefer_not_to_say',
      value: null,
    });
  });

  it('"What matters most" must add up to 100 before anything is saved; rules and limits save with it', async () => {
    backend.status = { complete: true, items: [] };
    renderInShell(<PreferencesScreen />);
    await ready();

    expect(screen.getByText('Total: 100 of 100.')).toBeInTheDocument();
    const skills = screen.getByRole('spinbutton', { name: 'Skills' });
    await userEvent.clear(skills);
    await userEvent.type(skills, '50');
    expect(screen.getByText(/Total: 115 of 100/)).toBeInTheDocument();

    await userEvent.click(finishButton());
    const banner = await screen.findByText('Please fix this first');
    expect(banner.closest('[role="alert"], .jaa-banner')).toHaveTextContent(
      '"What matters most" must add up to 100. Now it is 115.',
    );
    expect(puts('/v1/preferences')).toHaveLength(0);
    expect(api.to('/v1/questionnaire/complete')).toHaveLength(0);
    expect(screen.getByText('More options').closest('details')).toHaveAttribute('open');

    const title = screen.getByRole('spinbutton', { name: 'Job title' });
    await userEvent.clear(title);
    await userEvent.type(title, '10');
    await userEvent.click(screen.getByRole('radio', { name: /Only easy jobs/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /My expected salary is the minimum/ }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Companies to hide' }), 'Initech{Enter}');
    const perRun = screen.getByRole('spinbutton', { name: 'Most in one go' });
    await userEvent.clear(perRun);
    await userEvent.type(perRun, '3');
    await userEvent.click(finishButton());

    await waitFor(() => expect(puts('/v1/preferences')).toHaveLength(1));
    expect(puts('/v1/preferences')[0]).toMatchObject({
      data: {
        routeFilter: 'easy_onsite',
        rankingWeights: { skills: 50, title: 10, location: 20, experience: 15, compensation: 5 },
        hardRules: { compensationMinimum: true, excludeCompanies: ['Initech'] },
        autoApply: { perRunCap: 3, perDayCap: 10 },
      },
    });
  });

  it('sending limits outside the allowed range block the save', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();

    const perDay = screen.getByRole('spinbutton', { name: 'Most per day' });
    await userEvent.clear(perDay);
    await userEvent.type(perDay, '500');
    await userEvent.click(finishButton());

    expect(
      await screen.findByText('"Most per day" must be a whole number from 1 to 200.'),
    ).toBeInTheDocument();
    expect(puts('/v1/preferences')).toHaveLength(0);
  });

  it('the CV title setting saves with the job wishes', async () => {
    backend.status = { complete: true, items: [] };
    renderInShell(<PreferencesScreen />);
    await ready();

    const checkbox = screen.getByRole('checkbox', { name: 'Use the job titles from my CV when I list none' });
    expect(checkbox).toBeChecked();
    await userEvent.click(checkbox);
    await userEvent.click(finishButton());
    await waitFor(() => expect(puts('/v1/preferences')).toHaveLength(1));
    expect(puts('/v1/preferences')[0]).toMatchObject({ data: { useSuggestedTitles: false } });
  });
});

describe('questionnaire helpers', () => {
  it('prints money with every unit and the lakh form where it is customary', () => {
    const yearly = describeMoney({
      type: 'amount',
      amount: 1_800_000,
      currency: 'INR',
      period: 'year',
      basis: 'gross',
      component: 'total',
    });
    expect(yearly).toMatch(/^INR\s1,800,000 per year \(18 LPA\), gross, total$/);
    const monthly = describeMoney({
      type: 'range',
      min: 12_000,
      max: 15_000,
      currency: 'AED',
      period: 'month',
      basis: 'gross',
      component: 'base',
    });
    expect(monthly).toMatch(/^AED\s12,000 – AED\s15,000 per month, gross, base$/);
    expect(unitSummary({ currency: '', period: '', basis: '', component: '' })).toBe(
      'currency not set (period not set), gross or net not set, base or total not set',
    );
  });

  it('never assumes a unit: an empty money draft is invalid field by field', () => {
    const parsed = parseMoneyDraft(moneyDraft(null, null));
    expect(parsed).toEqual({
      ok: false,
      errors: {
        amount: expect.any(String),
        currency: expect.any(String),
        period: expect.any(String),
        basis: expect.any(String),
        component: expect.any(String),
      },
    });
  });

  it('parses durations, words saved answers and names open items in plain words', () => {
    expect(parseDuration({ years: '6', months: '' })).toEqual({ months: 72 });
    expect(parseDuration({ years: '', months: '12' })).toHaveProperty('error');
    expect(parseDuration({ years: '2.5', months: '' })).toHaveProperty('error');
    expect(expiresAtFromDate('2027-01-31')).toBe('2027-01-31T23:59:59.000Z');
    expect(expiresAtFromDate('soon')).toBeNull();
    expect(questionnaireItemText('sponsorship_required:IN')).toEqual({
      label: `Visa needs for ${IN}`,
      section: 'rights',
    });
    expect(questionnaireItemText('earliest_start')).toEqual({
      label: 'When you can start',
      section: 'more-start',
    });
    expect(
      describeAnswer(
        answer({ key: 'experience.skill', scope: { skillId: 'fortinet' }, value: { months: 30 } } as never),
      ),
    ).toBe('2 years 6 months (30 months)');
  });

  it('reads the quick right-to-work choice back from the two saved answers', () => {
    const auth = (value: unknown, state = 'answered'): AnswerRecord =>
      answer({ key: 'work_authorization', scope: { country: 'AE' }, state, value } as never);
    const sponsor = (value: unknown, state = 'answered'): AnswerRecord =>
      answer({ key: 'sponsorship_required', scope: { country: 'AE' }, state, value } as never, 1);
    expect(rightsChoiceOf(auth({ answer: 'yes', detail: null }), sponsor({ answer: 'no' }))).toBe('yes');
    expect(rightsChoiceOf(auth({ answer: 'no', detail: null }), sponsor({ answer: 'yes' }))).toBe('visa');
    expect(rightsChoiceOf(auth(null, 'unknown'), sponsor(null, 'unknown'))).toBe('unsure');
    // Anything else was answered in detail and is not shown as a quick choice.
    expect(
      rightsChoiceOf(auth({ answer: 'conditional', detail: 'x' }), sponsor({ answer: 'no' })),
    ).toBeNull();
    expect(rightsChoiceOf(null, null)).toBeNull();
  });
});

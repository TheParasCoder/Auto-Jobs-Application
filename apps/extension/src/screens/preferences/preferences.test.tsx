// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import { PreferencesScreen } from '.';
import { describeAnswer, parseDuration, parseMoneyDraft, moneyDraft } from './answers';
import { expiresAtFromDate } from './choice';
import { countryName } from './countries';
import { describeMoney, questionnaireItemText, unitSummary } from './labels';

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

const ready = (): Promise<HTMLElement> => screen.findByRole('tablist', { name: 'Questionnaire sections' });
const openTab = (name: string): Promise<void> => userEvent.click(screen.getByRole('tab', { name }));
const puts = (path: string): unknown[] =>
  api
    .to(path)
    .filter((request) => request.method === 'PUT')
    .map((request) => request.body);
const withPreferences = (patch: Partial<Preferences>, version = 3): void => {
  backend.preferences = { data: { ...defaults(), ...patch }, version };
};

describe('Preferences: states and the required list', () => {
  it('loading, then the list of what is still required in plain words', async () => {
    renderInShell(<PreferencesScreen />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading your preferences and answers');

    await ready();
    const required = await screen.findByRole('list', { name: 'Still required' });
    const items = within(required)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(items).toEqual([
      'At least one target location · in Job targets',
      `Relocation to Dubai, ${AE} · in Job targets`,
      'Expected pay · in Experience and pay',
      `Work authorization for ${AE} · in Work rights`,
    ]);
    expect(screen.getByText('4 items still required')).toBeInTheDocument();
    expect(screen.getByText('Optional and open: Current pay.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Complete questionnaire' })).toBeDisabled();

    await userEvent.click(within(required).getByRole('button', { name: /Expected pay/ }));
    expect(screen.getByRole('tab', { name: 'Experience and pay' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Experience and pay' })).toHaveFocus();
    expect(screen.getByRole('heading', { level: 3, name: 'Expected pay' })).toBeInTheDocument();
  });

  it('error: shows the message of the error envelope and retries', async () => {
    backend.overrides.set('GET /v1/preferences', () =>
      apiError(503, 'service_unavailable', 'The database is restarting.'),
    );
    renderInShell(<PreferencesScreen />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your preferences could not be loaded');
    expect(alert).toHaveTextContent('The database is restarting.');

    backend.overrides.clear();
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await ready()).toBeInTheDocument();
  });

  it('offline: everything that writes is disabled, loaded answers stay visible', async () => {
    withPreferences({ locations: [{ city: 'Dubai', country: 'AE' }] });
    const harness = renderInShell(<PreferencesScreen />);
    await ready();

    harness.setShell({ online: false });

    expect(screen.getByRole('textbox', { name: 'Job titles to search for' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add location' })).toBeDisabled();
    expect(screen.getByRole('button', { name: `Remove Dubai, ${AE}` })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save preferences' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Complete questionnaire' })).toBeDisabled();
    expect(screen.getByText(/You are offline\. Changes can be saved/)).toBeInTheDocument();
    await openTab('Experience and pay');
    expect(screen.getByRole('button', { name: 'Save total experience' })).toBeDisabled();
  });
});

describe('Preferences: job targets', () => {
  it('title chips work with the keyboard: Enter adds, Backspace and Remove take away', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    const box = screen.getByRole('textbox', { name: 'Job titles to search for' });

    await userEvent.type(box, 'IT Support Engineer{Enter}');
    await userEvent.type(box, 'Network Engineer{Enter}');
    const chips = screen.getByRole('list', { name: 'Job titles to search for: current entries' });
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
    expect(screen.queryByRole('list', { name: 'Job titles to search for: current entries' })).toBeNull();
    expect(box).toHaveFocus();
  });

  it('shows the CV suggestions with their reason and adds one as an explicit title', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();

    expect(screen.getByRole('checkbox', { name: /Use the titles suggested from my CV/ })).toBeChecked();
    expect(await screen.findByText(/used for searches now, because you list no titles/)).toBeInTheDocument();
    expect(screen.getByText(/Your most recent role/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Add IT Support Engineer to my titles' }));
    expect(screen.getByText('In your list')).toBeInTheDocument();
    expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument();
  });

  it('saves titles, locations, work modes, employment types and relocation in one preferences document', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    expect(screen.getByRole('button', { name: 'Save preferences' })).toBeDisabled();

    await userEvent.type(
      screen.getByRole('textbox', { name: 'Job titles to search for' }),
      'AV Engineer{Enter}',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add location' }));
    expect(screen.getByText('Choose the country first.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Country to add' }), 'AE');
    await userEvent.type(screen.getByRole('textbox', { name: 'City to add (optional)' }), 'Dubai');
    await userEvent.click(screen.getByRole('button', { name: 'Add location' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Hybrid' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'On-site' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Full-time' }));
    const willing = screen.getByRole('group', { name: 'Would you relocate for a job?' });
    // The stored default is shown as it is: open, and still listed as required.
    expect(within(willing).getByRole('radio', { name: 'Not sure yet' })).toBeChecked();
    await userEvent.click(within(willing).getByRole('radio', { name: 'It depends' }));

    await userEvent.click(screen.getByRole('button', { name: 'Save preferences' }));

    await waitFor(() => expect(puts('/v1/preferences')).toHaveLength(1));
    expect(puts('/v1/preferences')[0]).toEqual({
      expectedVersion: null,
      data: {
        ...defaults(),
        targetTitles: ['AV Engineer'],
        locations: [{ city: 'Dubai', country: 'AE' }],
        workModes: ['hybrid', 'onsite'],
        employmentTypes: ['full_time'],
        relocation: { willing: 'conditional' },
      },
    });
    expect(await screen.findByText('No unsaved changes.')).toBeInTheDocument();
    // The required list is re-read after the save.
    await waitFor(() => expect(api.to('/v1/questionnaire').length).toBeGreaterThanOrEqual(2));

    // A second save sends the version that the first one returned.
    await userEvent.click(screen.getByRole('checkbox', { name: 'Remote' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    await waitFor(() => expect(puts('/v1/preferences')).toHaveLength(2));
    expect(puts('/v1/preferences')[1]).toMatchObject({ expectedVersion: 1 });
  });

  it('shows the server message when preferences are refused', async () => {
    backend.overrides.set('PUT /v1/preferences', () =>
      apiError(409, 'version_conflict', 'Your preferences were changed in another window.'),
    );
    renderInShell(<PreferencesScreen />);
    await ready();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Remote' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save preferences' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your preferences were changed in another window.',
    );
    expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument();
  });

  it('relocation destinations are answers: "It depends" needs its conditions', async () => {
    withPreferences({ locations: [{ city: 'Dubai', country: 'AE' }], relocation: { willing: 'yes' } });
    renderInShell(<PreferencesScreen />);
    await ready();

    const card = screen.getByRole('region', { name: `Relocation to Dubai, ${AE}` });
    expect(card).toHaveTextContent('Not answered');
    await userEvent.click(within(card).getByRole('button', { name: /^Save/ }));
    expect(within(card).getByText('Choose one of the options.')).toBeInTheDocument();

    await userEvent.click(within(card).getByRole('radio', { name: 'It depends' }));
    await userEvent.click(within(card).getByRole('button', { name: /^Save/ }));
    expect(within(card).getByText(/Say what it depends on/)).toBeInTheDocument();
    expect(puts('/v1/answers')).toHaveLength(0);

    await userEvent.type(
      within(card).getByRole('textbox', { name: /Conditions for relocating/ }),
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
    expect(await within(card).findByText('Saved')).toBeInTheDocument();
    expect(card).toHaveTextContent('Saved answer: It depends: Only with family visa support');

    // Another destination can be added and answered on its own.
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Destination country' }), 'IN');
    await userEvent.click(screen.getByRole('button', { name: 'Add destination' }));
    expect(screen.getByRole('region', { name: `Relocation to ${IN}` })).toBeInTheDocument();
  });
});

describe('Preferences: experience, pay and availability', () => {
  it('expected pay needs every unit, shows them next to the amount, and saves them all', async () => {
    withPreferences({ market: { country: 'AE', currency: 'AED' } });
    renderInShell(<PreferencesScreen />);
    await ready();
    await openTab('Experience and pay');

    expect(screen.getByRole('combobox', { name: 'Expected pay applies to' })).toHaveValue('AE');
    const amount = screen.getByRole('spinbutton', { name: /Expected pay: amount/ });
    expect(screen.getByRole('textbox', { name: /Expected pay: currency code/ })).toHaveValue('AED');
    await userEvent.type(amount, '15000');
    await userEvent.click(screen.getByRole('button', { name: 'Save expected pay' }));

    expect(screen.getByText('Choose the pay period.')).toBeInTheDocument();
    expect(screen.getByText('Choose gross or net.')).toBeInTheDocument();
    expect(screen.getByText('Choose base pay or total package.')).toBeInTheDocument();
    expect(puts('/v1/answers')).toHaveLength(0);

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: /Expected pay: pay period/ }),
      'month',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: /Expected pay: gross or net/ }),
      'gross',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: /Expected pay: base or total/ }),
      'base',
    );
    expect(screen.getByText('Units: AED per month, gross, base')).toBeInTheDocument();
    expect(amount).toHaveAccessibleDescription(expect.stringContaining('AED per month, gross, base'));
    await userEvent.click(
      screen.getByRole('checkbox', { name: /Expected pay: allow converting between monthly and yearly/ }),
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Reuse of expected pay' }),
      'ask_each_time',
    );
    fireEvent.change(screen.getByLabelText('expected pay: expires on (optional)'), {
      target: { value: '2027-06-30' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save expected pay' }));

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
    const saved = await screen.findByText(/^Saved answer: /);
    expect(saved).toHaveTextContent('per month, gross, base');
    expect(saved).toHaveTextContent('AED');
    expect(saved).toHaveTextContent('month and year figures may be converted');
  });

  it('a range in another market: lowest must not exceed highest, and the scope follows the choice', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    await openTab('Experience and pay');

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Expected pay applies to' }), 'IN');
    const kind = screen.getByRole('group', { name: 'Expected pay: one amount or a range' });
    await userEvent.click(within(kind).getByRole('radio', { name: 'A range (lowest to highest)' }));
    await userEvent.type(screen.getByRole('spinbutton', { name: /Expected pay: lowest amount/ }), '2200000');
    await userEvent.type(screen.getByRole('spinbutton', { name: /Expected pay: highest amount/ }), '1800000');
    await userEvent.type(screen.getByRole('textbox', { name: /Expected pay: currency code/ }), 'inr');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Expected pay: pay period/ }), 'year');
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: /Expected pay: gross or net/ }),
      'gross',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: /Expected pay: base or total/ }),
      'total',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save expected pay' }));
    expect(screen.getByText('The highest amount is below the lowest.')).toBeInTheDocument();

    const highest = screen.getByRole('spinbutton', { name: /Expected pay: highest amount/ });
    await userEvent.clear(highest);
    await userEvent.type(highest, '2400000');
    await userEvent.click(screen.getByRole('button', { name: 'Save expected pay' }));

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
    expect(await screen.findByRole('heading', { name: `Expected pay for ${IN}` })).toBeInTheDocument();
  });

  it('current pay is optional and can be withheld', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    await openTab('Experience and pay');

    expect(screen.getByText('Optional, not answered')).toBeInTheDocument();
    const how = screen.getByRole('group', { name: 'Current pay: how do you want to answer?' });
    await userEvent.click(within(how).getByRole('radio', { name: 'Prefer not to say' }));
    expect(screen.queryByRole('spinbutton', { name: /Current pay: amount/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save current pay' }));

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

    await userEvent.click(screen.getByRole('button', { name: 'Remove saved current pay' }));
    await waitFor(() => expect(api.to(`/v1/answers/${ANSWER_IDS[0]}`)).toHaveLength(1));
    expect(api.to(`/v1/answers/${ANSWER_IDS[0]}`)[0]?.method).toBe('DELETE');
    expect(await screen.findByText('Optional, not answered')).toBeInTheDocument();
  });

  it('total experience takes the CV suggestion only when asked; skill experience is separate', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    await openTab('Experience and pay');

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

    await userEvent.selectOptions(
      await screen.findByRole('combobox', { name: 'Skill to add experience for' }),
      'fortinet',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add skill experience' }));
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

  it('notice period in days and earliest start, with the server message when a save fails', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    await openTab('Experience and pay');

    await userEvent.type(screen.getByRole('spinbutton', { name: /^Notice period/ }), '30');
    await userEvent.click(screen.getByRole('button', { name: 'Save notice period' }));
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(1));
    expect(puts('/v1/answers')[0]).toMatchObject({ key: 'notice_period', scope: {}, value: { days: 30 } });

    await userEvent.click(screen.getByRole('button', { name: 'Save earliest start' }));
    expect(screen.getByText('Choose one of the two options.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'As soon as my notice period ends' }));
    backend.overrides.set('PUT /v1/answers', () =>
      apiError(400, 'validation_failed', 'The answer could not be stored. Check it and try again.'),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save earliest start' }));
    const card = screen.getByRole('region', { name: 'Earliest start' });
    expect(await within(card).findByRole('alert')).toHaveTextContent(
      'The answer could not be stored. Check it and try again.',
    );

    backend.overrides.clear();
    await userEvent.click(screen.getByRole('button', { name: 'Save earliest start' }));
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(3));
    expect(puts('/v1/answers')[2]).toMatchObject({
      key: 'earliest_start',
      state: 'answered',
      value: { afterNoticePeriod: true },
    });
  });
});

describe('Preferences: work rights and search rules', () => {
  it('work authorization and sponsorship are asked per target country with five states', async () => {
    withPreferences({
      locations: [
        { city: 'Dubai', country: 'AE' },
        { city: null, country: 'IN' },
      ],
    });
    renderInShell(<PreferencesScreen />);
    await ready();
    await openTab('Work rights');

    const authorization = screen.getByRole('group', { name: `Are you authorized to work in ${AE}?` });
    expect(
      within(authorization)
        .getAllByRole('radio')
        .map((radio) => radio.parentElement?.textContent),
    ).toEqual(['Yes', 'No', 'It depends', 'Prefer not to say', 'Not sure yet']);
    expect(screen.getByRole('group', { name: `Are you authorized to work in ${IN}?` })).toBeInTheDocument();

    await userEvent.click(within(authorization).getByRole('radio', { name: 'Yes' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: `Work authorization details for ${AE} (optional)` }),
      'Employment visa',
    );
    await userEvent.click(screen.getByRole('button', { name: `Save work authorization for ${AE}` }));
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(1));
    expect(puts('/v1/answers')[0]).toEqual({
      key: 'work_authorization',
      scope: { country: 'AE' },
      state: 'answered',
      value: { answer: 'yes', detail: 'Employment visa' },
      reusePermission: 'always',
      expiresAt: null,
    });

    const sponsorship = screen.getByRole('group', {
      name: `Would you need visa sponsorship to work in ${IN}?`,
    });
    await userEvent.click(within(sponsorship).getByRole('radio', { name: 'Prefer not to say' }));
    await userEvent.click(screen.getByRole('button', { name: `Save sponsorship need for ${IN}` }));
    await waitFor(() => expect(puts('/v1/answers')).toHaveLength(2));
    expect(puts('/v1/answers')[1]).toMatchObject({
      key: 'sponsorship_required',
      scope: { country: 'IN' },
      state: 'prefer_not_to_say',
      value: null,
    });
  });

  it('ranking weights must add up to 100 before preferences can be saved', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    await openTab('Search rules');

    expect(screen.getByText('Total: 100 of 100.')).toBeInTheDocument();
    const skills = screen.getByRole('spinbutton', { name: 'Skills weight' });
    await userEvent.clear(skills);
    await userEvent.type(skills, '50');
    expect(screen.getByText(/Total: 115 of 100/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ranking weights must add up to 100. They add up to 115 now.',
    );
    expect(puts('/v1/preferences')).toHaveLength(0);

    const title = screen.getByRole('spinbutton', { name: 'Job title weight' });
    await userEvent.clear(title);
    await userEvent.type(title, '10');
    await userEvent.click(screen.getByRole('radio', { name: 'Easy / on-site applications only' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'My expected pay is a minimum' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Companies to exclude' }), 'Initech{Enter}');
    const perRun = screen.getByRole('spinbutton', { name: 'Applications per run' });
    await userEvent.clear(perRun);
    await userEvent.type(perRun, '3');
    await userEvent.click(screen.getByRole('button', { name: 'Save preferences' }));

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

  it('auto-apply caps outside the allowed range block the save', async () => {
    renderInShell(<PreferencesScreen />);
    await ready();
    await openTab('Search rules');

    const perDay = screen.getByRole('spinbutton', { name: 'Applications per day' });
    await userEvent.clear(perDay);
    await userEvent.type(perDay, '500');
    await userEvent.click(screen.getByRole('button', { name: 'Save preferences' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Applications per day must be a whole number from 1 to 200.',
    );
    expect(puts('/v1/preferences')).toHaveLength(0);
  });
});

describe('Preferences: completing the questionnaire', () => {
  beforeEach(() => {
    backend.status = {
      complete: true,
      items: [{ id: 'target_titles', required: true, satisfied: true, state: 'answered' }],
    };
  });

  it('completes through its route and reloads the onboarding state', async () => {
    const { shell } = renderInShell(<PreferencesScreen />);
    await ready();

    expect(await screen.findByText('Nothing is missing')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Complete questionnaire' }));

    await waitFor(() => expect(api.to('/v1/questionnaire/complete')).toHaveLength(1));
    expect(api.to('/v1/questionnaire/complete')[0]?.method).toBe('POST');
    await waitFor(() => expect(shell.refreshMe).toHaveBeenCalled());
  });

  it('shows the server message when something is still missing', async () => {
    backend.overrides.set('POST /v1/questionnaire/complete', () =>
      apiError(409, 'onboarding_incomplete', 'Expected pay is still missing.'),
    );
    renderInShell(<PreferencesScreen />);
    await ready();
    await screen.findByText('Nothing is missing');

    await userEvent.click(screen.getByRole('button', { name: 'Complete questionnaire' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The questionnaire is not complete yet');
    expect(alert).toHaveTextContent('Expected pay is still missing.');
  });

  it('once complete, offers the next step instead', async () => {
    const { shell } = renderInShell(<PreferencesScreen />, {
      me: makeMe({ hasApprovedProfile: true, questionnaireComplete: true, complete: true }),
    });
    await ready();

    expect(screen.getByText('Questionnaire complete')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Complete questionnaire' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Go to Find Jobs' }));
    expect(shell.navigate).toHaveBeenCalledWith('find-jobs');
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

  it('parses durations and words saved answers', () => {
    expect(parseDuration({ years: '6', months: '' })).toEqual({ months: 72 });
    expect(parseDuration({ years: '', months: '12' })).toHaveProperty('error');
    expect(parseDuration({ years: '2.5', months: '' })).toHaveProperty('error');
    expect(expiresAtFromDate('2027-01-31')).toBe('2027-01-31T23:59:59.000Z');
    expect(expiresAtFromDate('soon')).toBeNull();
    expect(questionnaireItemText('sponsorship_required:IN')).toEqual({
      label: `Sponsorship need for ${IN}`,
      tab: 'rights',
    });
    expect(
      describeAnswer({
        id: ANSWER_IDS[0]!,
        key: 'experience.skill',
        scope: { skillId: 'fortinet' },
        state: 'answered',
        value: { months: 30 },
        source: 'user',
        reusePermission: 'always',
        approvedAt: '2026-12-06T10:00:00.000Z',
        expiresAt: null,
      }),
    ).toBe('2 years 6 months (30 months)');
  });
});

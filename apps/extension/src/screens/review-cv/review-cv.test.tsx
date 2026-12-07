// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AnswerRecord,
  Evidence,
  Field,
  ProfileData,
  ProfileRevision,
  ProfileState,
  Resume,
  ResumeExtraction,
} from '@jaa/contracts';
import { CV_MANUAL_REASONS, CV_REJECT_REASONS } from '@jaa/contracts/enums';
import { installChromeMock } from '../../../test/chrome-mock';
import { apiError, installFakeApi, json, tokens, type FakeApi, type Handler } from '../../../test/fake-api';
import { writeSession } from '../../lib/session-store';
import { clearQueryCache } from '../../state/query';
import { captureDownloads, makeMe, renderInShell } from '../account/testing';
import { autoPickCandidate, CheckStep, ReviewCvScreen, type CheckStepProps } from '.';
import { countNewItems, countUnconfirmed, emptyProfile, formatPeriod } from './profile-data';
import { checkFileBeforeUpload, MAX_CV_BYTES, resumeMessage, timing } from './resume-messages';

const CV_ID = '0a3b0b55-6a0e-4a53-8d2a-6f6f5b7f1c11';
const CV2_ID = '1b4c1c66-7b1f-4b64-9e3b-7a7a6c8a2d22';
const EXTRACTION_ID = '2c5d2d77-8c2a-4c75-8f4c-8b8b7d9b3e33';
const REVISION_ID = '3d6e3e88-9d3b-4d86-9a5d-9c9c8eac4f44';

const evidence = (text: string, line: number): Evidence => ({ text, page: 1, line, cvAssetId: CV_ID });

function extracted<T>(value: T, confidence: number, snippet: string): Field<T> {
  return { value, confidence, evidence: [evidence(snippet, 2)], origin: 'extracted', confirmed: false };
}

function profileData(): ProfileData {
  const data = emptyProfile();
  data.contact.fullName = { ...extracted('Asha Verma', 0.97, 'ASHA VERMA'), confirmed: true };
  data.contact.email = extracted('asha.verma@example.com', 0.92, 'asha.verma@example.com | Dubai');
  data.headline = extracted('IT Support Engineer', 0.45, 'IT Support Engineer with 6 years');
  data.roles = [
    {
      id: 'role-1',
      origin: 'extracted',
      confirmed: false,
      confidence: 0.84,
      evidence: [evidence('IT Support Engineer, Acme Gulf LLC, Mar 2019 - Present', 12)],
      title: 'IT Support Engineer',
      employer: 'Acme Gulf LLC',
      location: 'Dubai',
      start: '2019-03',
      end: 'present',
      description: null,
      skills: ['fortinet'],
    },
    {
      id: 'role-2',
      origin: 'extracted',
      confirmed: true,
      confidence: 0.4,
      evidence: [],
      title: 'Freelance technician',
      employer: null,
      location: null,
      start: null,
      end: null,
      description: null,
      skills: [],
    },
  ];
  data.skills = [
    {
      id: 'skill-1',
      origin: 'extracted',
      confirmed: true,
      confidence: 0.9,
      evidence: [evidence('Fortinet firewalls', 20)],
      skillId: 'fortinet',
      label: 'Fortinet',
    },
  ];
  data.experience = {
    suggestedTotalMonths: 93,
    snapshotDate: '2026-11-30',
    intervals: [{ roleId: 'role-1', start: '2019-03', end: '2026-11' }],
    notCounted: [{ roleId: 'role-2', reason: 'No start month could be read.' }],
  };
  return data;
}

function revision(
  data: ProfileData,
  version: number,
  status: 'draft' | 'approved' = 'draft',
): ProfileRevision {
  return {
    id: REVISION_ID,
    revisionNo: 1,
    status,
    data,
    version,
    basedOnCvAssetId: CV_ID,
    approvedAt: status === 'approved' ? '2026-12-01T09:00:00.000Z' : null,
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
  };
}

function resume(overrides: Partial<Resume> = {}): Resume {
  return {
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
    isActive: false,
    actionable: { message: '', canFinishManually: false, canReplace: false },
    ...overrides,
  };
}

interface Backend {
  resumes: Resume[];
  profile: ProfileState;
  answers: AnswerRecord[];
  extraction: ResumeExtraction | null;
  /** Answers for one `METHOD /path` instead of the default behaviour. */
  overrides: Map<string, Handler>;
}

let backend: Backend;
let api: FakeApi;

const route: Handler = (request) => {
  const { pathname } = request.url;
  const override = backend.overrides.get(`${request.method} ${pathname}`);
  if (override !== undefined) return override(request);
  if (pathname === '/v1/resumes' && request.method === 'GET') return json(200, { items: backend.resumes });
  if (pathname === '/v1/resumes' && request.method === 'POST') {
    const file = (request.body as FormData).get('file') as File;
    const created = resume({
      id: CV2_ID,
      versionNo: 2,
      filename: file.name,
      status: 'quarantined',
      parsedAt: null,
    });
    backend.resumes = [...backend.resumes, created];
    return json(202, created);
  }
  if (pathname === '/v1/profile' && request.method === 'GET') return json(200, backend.profile);
  if (pathname === '/v1/answers') return json(200, { items: backend.answers });
  if (pathname === '/v1/profile/draft') {
    const body = request.body as { data: ProfileData };
    const draft = revision(body.data, (backend.profile.draft?.version ?? 0) + 1);
    backend.profile = { ...backend.profile, draft };
    return json(200, draft);
  }
  if (pathname === '/v1/profile/approve') {
    const approved = revision(backend.profile.draft?.data ?? emptyProfile(), 1, 'approved');
    backend.profile = { ...backend.profile, draft: null, approved };
    return json(200, approved);
  }
  const select = /^\/v1\/resumes\/([^/]+)\/select$/.exec(pathname);
  if (select !== null) {
    backend.resumes = backend.resumes.map((item) => ({ ...item, isActive: item.id === select[1] }));
    return json(200, { activeCvId: select[1] });
  }
  if (pathname === `/v1/resumes/${CV_ID}/download`) {
    return new Response('%PDF-1.7 test', {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="asha-verma-cv.pdf"',
      },
    });
  }
  if (pathname === `/v1/resumes/${CV2_ID}/extraction` && backend.extraction !== null) {
    return json(200, backend.extraction);
  }
  if (pathname.startsWith('/v1/profile/proposals/')) {
    backend.profile = { ...backend.profile, pendingProposals: [] };
    return pathname.endsWith('/apply')
      ? json(200, backend.profile.draft ?? revision(emptyProfile(), 1))
      : new Response(null, { status: 204 });
  }
  return apiError(404, 'not_found', 'Not found.');
};

beforeEach(async () => {
  installChromeMock();
  await writeSession(tokens('g1'));
  backend = {
    resumes: [resume({ isActive: true })],
    profile: { draft: revision(profileData(), 3), approved: null, activeCvId: CV_ID, pendingProposals: [] },
    answers: [],
    extraction: null,
    overrides: new Map(),
  };
  api = installFakeApi(route);
  timing.pollMs = 2000;
});
afterEach(() => clearQueryCache());

const pdf = (name = 'new-cv.pdf', size = 2048): File =>
  new File([new Uint8Array(size)], name, { type: 'application/pdf' });
const fileInput = (): HTMLInputElement => screen.getByLabelText(/Choose your CV/);
const dropZone = (): HTMLElement => screen.getByTestId('cv-drop-zone');
const uploads = (): FakeApi['requests'] =>
  api.to('/v1/resumes').filter((request) => request.method === 'POST');
const selects = (id = CV_ID): FakeApi['requests'] => api.to(`/v1/resumes/${id}/select`);
const draftBodies = (): { data: ProfileData; expectedVersion: number | null }[] =>
  api
    .to('/v1/profile/draft')
    .map((request) => request.body as { data: ProfileData; expectedVersion: number | null });
const cardOf = (heading: HTMLElement): HTMLElement => heading.closest('.jaa-card') as HTMLElement;
const noProfile = (): ProfileState => ({
  draft: null,
  approved: null,
  activeCvId: null,
  pendingProposals: [],
});

function renderCheck(props: Partial<CheckStepProps> = {}, shell: Parameters<typeof renderInShell>[1] = {}) {
  const handlers: CheckStepProps = {
    manual: false,
    onStartManual: vi.fn(),
    onApproved: vi.fn(),
    onNext: vi.fn(),
    onOpenUpload: vi.fn(),
    ...props,
  };
  const me = makeMe({ hasParsedCv: true, activeCvId: CV_ID });
  return { handlers, ...renderInShell(<CheckStep {...handlers} />, { me, ...shell }) };
}

describe('Setup step 1: upload the CV', () => {
  it('loading, then one big drop zone with the upload limit and a hand-filled path', async () => {
    backend.resumes = [];
    backend.profile = noProfile();
    renderInShell(<ReviewCvScreen />);

    expect(screen.getAllByRole('status').some((node) => node.textContent?.includes('Loading'))).toBe(true);
    expect(await screen.findByText('Choose your CV')).toBeInTheDocument();
    expect(screen.getByText('PDF or Word (DOCX), up to 10 MB')).toBeInTheDocument();
    expect(fileInput()).toHaveAttribute('accept', expect.stringContaining('.docx'));
    expect(screen.getByRole('button', { name: 'No CV? Fill in by hand' })).toBeEnabled();
  });

  it('error: shows the message of the error envelope and retries', async () => {
    backend.overrides.set('GET /v1/resumes', () =>
      apiError(503, 'service_unavailable', 'Storage is not reachable.'),
    );
    backend.resumes = [];
    renderInShell(<ReviewCvScreen />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your CV files could not be loaded');
    expect(alert).toHaveTextContent('Storage is not reachable.');

    backend.overrides.clear();
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Choose your CV')).toBeInTheDocument();
  });

  it('uploads a chosen file as the multipart "file" part and shows "Reading your CV…"', async () => {
    backend.resumes = [];
    backend.profile = noProfile();
    const { shell } = renderInShell(<ReviewCvScreen />);
    await screen.findByText('Choose your CV');

    await userEvent.upload(fileInput(), pdf());

    await waitFor(() => expect(uploads()).toHaveLength(1));
    const sent = (uploads()[0]?.body as FormData).get('file') as File;
    expect(sent.name).toBe('new-cv.pdf');
    expect(sent.size).toBe(2048);
    expect(await screen.findByRole('heading', { name: 'Reading your CV…' })).toBeInTheDocument();
    expect(shell.refreshMe).toHaveBeenCalled();
  });

  it('refuses a wrong type and an oversized file before sending anything', async () => {
    backend.resumes = [];
    renderInShell(<ReviewCvScreen />);
    await screen.findByText('Choose your CV');

    fireEvent.drop(dropZone(), {
      dataTransfer: { files: [new File(['hello'], 'cv.txt', { type: 'text/plain' })] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Only PDF and Word (DOCX) files work');
    expect(screen.getByRole('heading', { name: 'We could not use this file' })).toBeInTheDocument();

    const big = pdf('huge.pdf', 16);
    Object.defineProperty(big, 'size', { value: MAX_CV_BYTES + 1 });
    fireEvent.drop(dropZone(), { dataTransfer: { files: [big] } });
    expect(await screen.findByText(/This file is too big/)).toBeInTheDocument();

    expect(uploads()).toHaveLength(0);
  });

  it('uploads a dropped DOCX file', async () => {
    backend.resumes = [];
    renderInShell(<ReviewCvScreen />);
    await screen.findByText('Choose your CV');
    const docx = new File([new Uint8Array(64)], 'cv.DOCX');

    fireEvent.dragEnter(dropZone(), { dataTransfer: { files: [docx] } });
    expect(dropZone()).toHaveClass('jaa-rc-drop--active');
    expect(screen.getByText('Drop it here')).toBeInTheDocument();
    fireEvent.drop(dropZone(), { dataTransfer: { files: [docx] } });

    await waitFor(() => expect(uploads()).toHaveLength(1));
  });

  it('shows the server message when the upload is rejected, and the drop zone stays for a retry', async () => {
    backend.resumes = [];
    backend.overrides.set('POST /v1/resumes', () =>
      apiError(415, 'file_unrecognized', 'This file is not a real PDF or DOCX document.'),
    );
    renderInShell(<ReviewCvScreen />);
    await screen.findByText('Choose your CV');

    await userEvent.upload(fileInput(), pdf('renamed.pdf'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This file is not a real PDF or DOCX document.',
    );
    expect(screen.getByText('renamed.pdf')).toBeInTheDocument();
    expect(fileInput()).toBeEnabled();
  });

  it('polls while a file is read, then picks the only CV by itself and offers step 2', async () => {
    timing.pollMs = 25;
    backend.resumes = [resume({ status: 'parsing', parsedAt: null })];
    backend.profile = noProfile();
    const { shell } = renderInShell(<ReviewCvScreen />);

    expect(await screen.findByRole('heading', { name: 'Reading your CV…' })).toBeInTheDocument();
    backend.resumes = [resume()];
    backend.profile = { ...backend.profile, draft: revision(profileData(), 1) };

    // No "Use this CV" dead end: the single readable CV is chosen through the select route.
    await waitFor(() => expect(selects()).toHaveLength(1));
    expect(selects()[0]?.method).toBe('POST');
    expect(await screen.findByRole('heading', { name: 'Got your CV!' })).toBeInTheDocument();
    expect(shell.refreshMe).toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Next: check your details' }));
    expect(await screen.findByRole('heading', { name: 'About you' })).toBeInTheDocument();
  });

  it('after "Upload a different CV", says the new file is ready and offers to send it instead', async () => {
    timing.pollMs = 25;
    const { shell } = renderInShell(<ReviewCvScreen />);
    expect(await screen.findByRole('heading', { name: 'Got your CV!' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Upload a different CV' }));
    await userEvent.upload(fileInput(), pdf('asha-2026.pdf'));
    await waitFor(() => expect(uploads()).toHaveLength(1));
    // The worker reads it.
    backend.resumes = backend.resumes.map((item) =>
      item.id === CV2_ID ? { ...item, status: 'parsed', parsedAt: '2026-12-01T09:00:00.000Z' } : item,
    );

    const card = cardOf(await screen.findByRole('heading', { name: 'Your new CV is ready' }));
    expect(card).toHaveTextContent('We read asha-2026.pdf. We still send asha-verma-cv.pdf');
    await userEvent.click(within(card).getByRole('button', { name: 'Send the new CV instead' }));
    await waitFor(() => expect(selects(CV2_ID)).toHaveLength(1));
    expect(shell.refreshMe).toHaveBeenCalled();
    const done = cardOf(await screen.findByRole('heading', { name: 'Got your CV!' }));
    expect(done).toHaveTextContent('We read asha-2026.pdf. We will send this CV');
  });

  it('tries the automatic pick once per file and does not loop on a refusal', async () => {
    backend.resumes = [resume()];
    backend.overrides.set(`POST /v1/resumes/${CV_ID}/select`, () =>
      apiError(409, 'conflict', 'This CV cannot be chosen.'),
    );
    renderInShell(<ReviewCvScreen />);

    await waitFor(() => expect(selects()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(selects()).toHaveLength(1);
  });

  it('picks nothing by itself when two CVs can be read: "Use this CV" chooses, Download is authorised', async () => {
    const saved = captureDownloads();
    backend.resumes = [
      resume(),
      resume({ id: CV2_ID, versionNo: 2, filename: 'asha-2026.docx', type: 'docx' }),
    ];
    const { shell } = renderInShell(<ReviewCvScreen />);

    const card = cardOf(await screen.findByRole('heading', { name: 'Which CV should we send?' }));
    expect(selects()).toHaveLength(0);
    const versions = within(card).getByRole('list', { name: 'Your CV versions' });
    await userEvent.click(within(versions).getByRole('button', { name: 'Use this CV (version 1)' }));
    await waitFor(() => expect(selects()).toHaveLength(1));
    expect(selects(CV2_ID)).toHaveLength(0);
    expect(shell.refreshMe).toHaveBeenCalled();
    expect(await screen.findByRole('heading', { name: 'Got your CV!' })).toBeInTheDocument();

    const files = screen.getByRole('list', { name: 'Your CV versions' });
    expect(within(files).getByText('We send this one')).toBeInTheDocument();
    await userEvent.click(within(files).getByRole('button', { name: 'Download version 1' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.name).toBe('asha-verma-cv.pdf');
    const [download] = api.to(`/v1/resumes/${CV_ID}/download`);
    expect(download?.headers.get('Authorization')).toBe('Bearer jaa_at_g1');
  });

  it('has a clear next step for every reject and manual reason', () => {
    for (const statusReason of CV_REJECT_REASONS) {
      const message = resumeMessage({
        status: 'rejected',
        statusReason,
        actionable: { message: '', canFinishManually: false, canReplace: true },
      });
      expect(message, statusReason).toMatch(/upload|save/i);
    }
    for (const statusReason of CV_MANUAL_REASONS) {
      const message = resumeMessage({
        status: 'needs_manual',
        statusReason,
        actionable: { message: '', canFinishManually: true, canReplace: true },
      });
      expect(message, statusReason).toContain('Upload a text-based file or fill in by hand.');
    }
    // The server's own words win when it sends some.
    expect(
      resumeMessage({
        status: 'rejected',
        statusReason: 'too_large',
        actionable: { message: 'Over 5 MB.', canFinishManually: false, canReplace: true },
      }),
    ).toBe('Over 5 MB.');
    expect(checkFileBeforeUpload({ name: 'cv.pdf', size: 0 })).toMatch(/empty/);
    expect(checkFileBeforeUpload({ name: 'cv.docx', size: 10 })).toBeNull();
    expect(autoPickCandidate([resume(), resume({ id: CV2_ID, versionNo: 2 })])).toBeNull();
    expect(autoPickCandidate([resume({ isActive: true })])).toBeNull();
    expect(autoPickCandidate([resume()])?.id).toBe(CV_ID);
  });

  it('an unreadable scan says what to do, and the hand-filled path creates the first draft', async () => {
    backend.resumes = [
      resume({
        status: 'needs_manual',
        statusReason: 'scanned_no_text',
        parsedAt: null,
        actionable: { message: '', canFinishManually: true, canReplace: true },
      }),
    ];
    backend.profile = noProfile();
    renderInShell(<ReviewCvScreen />);

    const problem = cardOf(await screen.findByRole('heading', { name: 'We could not read this CV' }));
    expect(problem).toHaveTextContent('This looks like a scan or a photo.');
    expect(problem).toHaveTextContent('Upload a text-based file or fill in by hand.');
    // The drop zone stays for another file.
    expect(fileInput()).toBeEnabled();

    await userEvent.click(within(problem).getByRole('button', { name: 'Fill in by hand' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Add job' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save job' }));
    expect(screen.getByText('Enter the job title.')).toBeInTheDocument();
    expect(api.to('/v1/profile/draft')).toHaveLength(0);

    await userEvent.type(screen.getByRole('textbox', { name: /^Job title/ }), 'Network Engineer');
    await userEvent.type(screen.getByRole('textbox', { name: /Started \(month\)/ }), '2020-13');
    await userEvent.click(screen.getByRole('button', { name: 'Save job' }));
    expect(
      screen.getByText('Year and month, like 2021-03.', { selector: '.jaa-field-error' }),
    ).toBeInTheDocument();

    const start = screen.getByRole('textbox', { name: /Started \(month\)/ });
    await userEvent.clear(start);
    await userEvent.type(start, '2020-01');
    await userEvent.click(screen.getByRole('checkbox', { name: 'I work here now' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save job' }));

    await waitFor(() => expect(draftBodies()).toHaveLength(1));
    const [body] = draftBodies();
    expect(body?.expectedVersion).toBeNull();
    expect(body?.data.roles).toHaveLength(1);
    expect(body?.data.roles[0]).toMatchObject({
      title: 'Network Engineer',
      start: '2020-01',
      end: 'present',
      employer: null,
      origin: 'user',
      confirmed: true,
    });
    expect(await screen.findByText('Network Engineer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Looks good' })).toBeEnabled();
  });
});

describe('Setup step 2: the CV that is sent', () => {
  it('asks to pick the CV when several can be read and none is chosen', async () => {
    backend.resumes = [resume(), resume({ id: CV2_ID, versionNo: 2 })];
    const { handlers } = renderCheck();
    const card = cardOf(await screen.findByRole('heading', { name: 'Pick the CV to send' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Choose my CV' }));
    expect(handlers.onOpenUpload).toHaveBeenCalled();
  });

  it('says that a readable file is still needed when none was read', async () => {
    backend.resumes = [resume({ status: 'needs_manual', statusReason: 'scanned' })];
    renderCheck();
    expect(await screen.findByRole('heading', { name: 'We still need your CV' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Pick the CV to send' })).toBeNull();
  });

  it('does not ask once a CV is chosen, or once setup is complete', async () => {
    renderCheck();
    await screen.findByRole('heading', { name: 'About you' });
    expect(screen.queryByRole('heading', { name: /CV to send|need your CV/ })).toBeNull();
    clearQueryCache();
    document.body.innerHTML = '';

    backend.resumes = [resume({ status: 'needs_manual' })];
    renderCheck(
      {},
      { me: makeMe({ hasApprovedProfile: true, questionnaireComplete: true, complete: true }) },
    );
    await screen.findByRole('heading', { name: 'About you' });
    expect(screen.queryByRole('heading', { name: /CV to send|need your CV/ })).toBeNull();
  });
});

describe('Setup step 2: check your details', () => {
  it('shows what was found as clean cards, flags unsure values, and renders no links', async () => {
    renderCheck();

    const about = cardOf(await screen.findByRole('heading', { name: 'About you' }));
    expect(about).toHaveTextContent('Asha Verma');
    expect(about).toHaveTextContent('asha.verma@example.com');
    expect(about).toHaveTextContent(/Phone\s*Not added/);
    // The job title was read with low certainty.
    expect(about).toHaveTextContent(/IT Support Engineer\s*!\s*Please check/);

    const roles = cardOf(screen.getByRole('heading', { name: /^Work experience/ }));
    expect(roles).toHaveTextContent('(2)');
    expect(roles).toHaveTextContent('Acme Gulf LLC · Dubai');
    expect(roles).toHaveTextContent(formatPeriod('2019-03', 'present'));
    expect(roles).toHaveTextContent('Not counted in your total: No start month could be read.');

    const skills = cardOf(screen.getByRole('heading', { name: /^Skills/ }));
    expect(within(skills).getByRole('listitem')).toHaveTextContent('Fortinet');
    for (const name of ['Education', 'Certificates', 'Languages', 'Links']) {
      expect(screen.getByRole('heading', { name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
    // Plain text only: nothing from the CV becomes a link.
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('edits "About you" with the keyboard and saves the draft with the expected version', async () => {
    renderCheck();
    const edit = await screen.findByRole('button', { name: 'Edit About you' });

    edit.focus();
    await userEvent.keyboard('{Enter}');
    // The focus moves into the form, so typing can start at once.
    expect(screen.getByRole('textbox', { name: 'Full name' })).toHaveFocus();
    const email = screen.getByRole('textbox', { name: 'Email' });
    await userEvent.clear(email);
    await userEvent.type(email, 'not-an-email');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('This does not look like an email address.')).toBeInTheDocument();
    expect(draftBodies()).toHaveLength(0);

    await userEvent.clear(email);
    await userEvent.type(email, 'asha@verma.example');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(draftBodies()).toHaveLength(1));
    const [body] = draftBodies();
    expect(body?.expectedVersion).toBe(3);
    expect(body?.data.contact.email).toMatchObject({
      value: 'asha@verma.example',
      origin: 'user',
      confirmed: true,
    });
    // Untouched values keep their provenance.
    expect(body?.data.contact.fullName).toMatchObject({ value: 'Asha Verma', origin: 'extracted' });
    expect(api.to('/v1/profile/draft')[0]?.method).toBe('PUT');
    expect(await screen.findByText('asha@verma.example')).toBeInTheDocument();
    // ... and the focus returns to the button that opened the form.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit About you' })).toHaveFocus());
  });

  it('keeps the keyboard focus through adding and keeping a list item', async () => {
    renderCheck();
    const add = await screen.findByRole('button', { name: 'Add language' });

    add.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('textbox', { name: /^Language/ })).toHaveFocus();
    await userEvent.keyboard('Hindi{Tab}Native{Tab}');
    expect(screen.getByRole('button', { name: 'Save language' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(draftBodies()).toHaveLength(1));
    expect(draftBodies()[0]?.data.languages[0]).toMatchObject({ name: 'Hindi', proficiency: 'Native' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add language' })).toHaveFocus());

    const remove = await screen.findByRole('button', { name: 'Remove language Hindi' });
    remove.focus();
    await userEvent.keyboard('{Enter}');
    // The safe choice gets the focus.
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove language Hindi' })).toHaveFocus());
    expect(draftBodies()).toHaveLength(1);
  });

  it('removes a job only after a second step', async () => {
    renderCheck();

    await userEvent.click(await screen.findByRole('button', { name: 'Remove job Freelance technician' }));
    expect(draftBodies()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove job Freelance technician' }));

    await waitFor(() => expect(draftBodies()).toHaveLength(1));
    expect(draftBodies()[0]?.data.roles.map((role) => role.id)).toEqual(['role-1']);
  });

  it('edits skills as chips: Enter adds one, the cross removes one', async () => {
    renderCheck();

    await userEvent.click(await screen.findByRole('button', { name: 'Edit Skills' }));
    const box = screen.getByRole('textbox', { name: 'Add a skill' });
    expect(box).toHaveFocus();
    await userEvent.type(box, 'fortinet{Enter}');
    expect(screen.getByText('"fortinet" is already in your list.')).toBeInTheDocument();
    await userEvent.clear(box);
    await userEvent.type(box, 'Cisco{Enter}');
    await waitFor(() => expect(draftBodies()).toHaveLength(1));
    expect(draftBodies()[0]?.data.skills.map((skill) => skill.label)).toEqual(['Fortinet', 'Cisco']);

    await userEvent.click(await screen.findByRole('button', { name: 'Remove Fortinet' }));
    await waitFor(() => expect(draftBodies()).toHaveLength(2));
    expect(draftBodies()[1]?.expectedVersion).toBe(4);
    expect(draftBodies()[1]?.data.skills.map((skill) => skill.label)).toEqual(['Cisco']);
  });

  it('shows the server message on a version conflict and offers a reload', async () => {
    backend.overrides.set('PUT /v1/profile/draft', () =>
      apiError(409, 'version_conflict', 'Your profile was changed somewhere else. Reload it and try again.'),
    );
    renderCheck();

    await userEvent.click(await screen.findByRole('button', { name: 'Remove job Freelance technician' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove job Freelance technician' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your change was not saved');
    expect(alert).toHaveTextContent('Your profile was changed somewhere else. Reload it and try again.');
    const before = api.to('/v1/profile').length;
    await userEvent.click(within(alert).getByRole('button', { name: 'Load my details again' }));
    await waitFor(() => expect(api.to('/v1/profile').length).toBe(before + 1));
  });

  it('asks "About 7 years 9 months – is that right?" and approves with the suggested total', async () => {
    const { handlers, shell } = renderCheck();

    const question = cardOf(await screen.findByRole('heading', { name: 'Your work experience' }));
    expect(question).toHaveTextContent('About 7 years 9 months – is that right?');
    await userEvent.click(within(question).getByRole('button', { name: 'Yes' }));
    expect(within(question).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Looks good' }));
    await waitFor(() => expect(api.to('/v1/profile/approve')).toHaveLength(1));
    expect(api.to('/v1/profile/approve')[0]?.body).toEqual({ expectedVersion: 3, confirmedTotalMonths: 93 });
    await waitFor(() => expect(handlers.onApproved).toHaveBeenCalled());
    expect(shell.refreshMe).toHaveBeenCalled();
    expect(await screen.findByText(/Your details are saved/)).toBeInTheDocument();
  });

  it('"Change" takes a typed total, checked before anything is sent', async () => {
    renderCheck();

    const question = cardOf(await screen.findByRole('heading', { name: 'Your work experience' }));
    await userEvent.click(within(question).getByRole('button', { name: 'Change total experience' }));
    const years = within(question).getByRole('spinbutton', { name: 'Years' });
    const months = within(question).getByRole('spinbutton', { name: 'Months' });
    expect(years).toHaveValue(7);
    expect(months).toHaveValue(9);

    await userEvent.clear(months);
    await userEvent.type(months, '14');
    await userEvent.click(screen.getByRole('button', { name: 'Looks good' }));
    expect(within(question).getByText(/Months must be between 0 and 11/)).toBeInTheDocument();
    expect(api.to('/v1/profile/approve')).toHaveLength(0);

    await userEvent.clear(years);
    await userEvent.type(years, '6');
    await userEvent.clear(months);
    await userEvent.type(months, '8');
    await userEvent.click(screen.getByRole('button', { name: 'Looks good' }));

    await waitFor(() => expect(api.to('/v1/profile/approve')).toHaveLength(1));
    expect(api.to('/v1/profile/approve')[0]?.body).toEqual({ expectedVersion: 3, confirmedTotalMonths: 80 });
  });

  it('keeps an already confirmed total unless the candidate changes it', async () => {
    backend.answers = [
      {
        id: '4e7f4f99-ae4c-4e97-8b6e-adad9fbd5a55',
        key: 'experience.total',
        scope: {},
        state: 'answered',
        value: { months: 84 },
        source: 'user',
        reusePermission: 'always',
        approvedAt: '2026-12-01T09:00:00.000Z',
        expiresAt: null,
      },
    ];
    renderCheck();

    const question = cardOf(await screen.findByRole('heading', { name: 'Your work experience' }));
    await waitFor(() => expect(question).toHaveTextContent('7 years'));
    expect(question).not.toHaveTextContent('is that right?');

    await userEvent.click(screen.getByRole('button', { name: 'Looks good' }));
    await waitFor(() => expect(api.to('/v1/profile/approve')).toHaveLength(1));
    expect(api.to('/v1/profile/approve')[0]?.body).toEqual({
      expectedVersion: 3,
      confirmedTotalMonths: null,
    });
  });

  it('a newer CV never overwrites: keep or take per field, add new items', async () => {
    const proposed = profileData();
    proposed.contact.fullName = extracted('Asha V. Verma', 0.9, 'ASHA V. VERMA');
    proposed.contact.phone = extracted('+971 50 000 0000', 0.8, '+971 50 000 0000');
    proposed.skills.push({
      id: 'skill-9',
      origin: 'extracted',
      confirmed: false,
      confidence: 0.8,
      evidence: [],
      skillId: 'cisco',
      label: 'Cisco',
    });
    backend.resumes.push(resume({ id: CV2_ID, versionNo: 2, filename: 'asha-2026.docx', type: 'docx' }));
    backend.extraction = {
      extractionId: EXTRACTION_ID,
      proposalStatus: 'pending',
      data: proposed,
      warnings: ['Two columns were detected; the reading order may be wrong.'],
    } as unknown as ResumeExtraction;
    backend.profile.pendingProposals = [
      { extractionId: EXTRACTION_ID, resumeId: CV2_ID, createdAt: '2026-12-05T10:00:00.000Z' },
    ];
    renderCheck();

    const card = cardOf(await screen.findByRole('heading', { name: 'Your newer CV has changes' }));
    expect(card).toHaveTextContent('asha-2026.docx differs from your details');
    expect(await within(card).findByText(/Two columns were detected/)).toBeInTheDocument();
    const name = within(card).getByRole('group', { name: 'Name' });
    expect(within(name).getByRole('radio', { name: 'Keep: Asha Verma' })).toBeChecked();
    // An empty field takes the new value by default.
    expect(within(card).getByRole('radio', { name: 'Use the new one: +971 50 000 0000' })).toBeChecked();
    expect(within(card).queryByRole('group', { name: 'Email' })).toBeNull();
    expect(within(card).getByRole('checkbox', { name: /Also add: 1 skill/ })).toBeChecked();

    await userEvent.click(within(name).getByRole('radio', { name: 'Use the new one: Asha V. Verma' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Save my choices' }));

    const path = `/v1/profile/proposals/${EXTRACTION_ID}/apply`;
    await waitFor(() => expect(api.to(path)).toHaveLength(1));
    expect(api.to(path)[0]?.body).toEqual({
      takeFields: ['contact.fullName', 'contact.phone'],
      addNewItems: true,
    });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Your newer CV has changes' })).toBeNull(),
    );
  });

  it('ignores the changes of a newer CV through their own route', async () => {
    backend.extraction = {
      extractionId: EXTRACTION_ID,
      proposalStatus: 'pending',
      data: profileData(),
      warnings: [],
    } as unknown as ResumeExtraction;
    backend.profile.pendingProposals = [
      { extractionId: EXTRACTION_ID, resumeId: CV2_ID, createdAt: '2026-12-05T10:00:00.000Z' },
    ];
    renderCheck();

    const card = cardOf(await screen.findByRole('heading', { name: 'Your newer CV has changes' }));
    expect(card).toHaveTextContent('A newer CV differs from your details');
    expect(await within(card).findByText('This CV has nothing new for your details.')).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Ignore these changes' }));

    const path = `/v1/profile/proposals/${EXTRACTION_ID}/dismiss`;
    await waitFor(() => expect(api.to(path)).toHaveLength(1));
    expect(api.to(path)[0]?.method).toBe('POST');
  });

  it('with no details yet, "We read your CV" shows what was found and "Use these details" starts them', async () => {
    backend.extraction = {
      extractionId: EXTRACTION_ID,
      proposalStatus: 'pending',
      data: profileData(),
      warnings: [],
    } as unknown as ResumeExtraction;
    backend.profile = {
      ...noProfile(),
      pendingProposals: [
        { extractionId: EXTRACTION_ID, resumeId: CV2_ID, createdAt: '2026-12-05T10:00:00.000Z' },
      ],
    };
    const { handlers } = renderCheck();

    const card = cardOf(await screen.findByRole('heading', { name: 'We read your CV' }));
    const found = await within(card).findByRole('list', { name: 'Some of your skills' });
    expect(found).toHaveTextContent('Fortinet');
    expect(card).toHaveTextContent('2 jobs, 1 skill');
    await userEvent.click(within(card).getByRole('button', { name: 'Fill in by hand instead' }));
    expect(handlers.onStartManual).toHaveBeenCalled();
    await userEvent.click(within(card).getByRole('button', { name: 'Use these details' }));

    const path = `/v1/profile/proposals/${EXTRACTION_ID}/apply`;
    await waitFor(() => expect(api.to(path)).toHaveLength(1));
    expect(api.to(path)[0]?.body).toEqual({
      takeFields: ['contact.fullName', 'contact.email', 'headline'],
      addNewItems: true,
    });
  });

  it('with nothing at all, offers to upload or to fill in by hand', async () => {
    backend.resumes = [];
    backend.profile = noProfile();
    const { handlers } = renderCheck();

    expect(await screen.findByRole('heading', { name: 'No details yet' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Upload my CV' }));
    expect(handlers.onOpenUpload).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Fill in by hand' }));
    expect(handlers.onStartManual).toHaveBeenCalled();
  });

  it('once approved, offers the next step instead', async () => {
    backend.profile = { ...backend.profile, draft: null, approved: revision(profileData(), 1, 'approved') };
    const { handlers } = renderCheck(
      {},
      { me: makeMe({ hasParsedCv: true, activeCvId: CV_ID, hasApprovedProfile: true }) },
    );

    expect(await screen.findByText(/Your details are saved/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Looks good' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Next: your job wishes' }));
    expect(handlers.onNext).toHaveBeenCalled();
  });

  it('offline: loaded data stays visible and everything that writes is disabled', async () => {
    const harness = renderCheck();
    await screen.findByRole('heading', { name: 'About you' });

    harness.setShell({ online: false });

    expect(screen.getByText('You are offline. You can look, but saving is off.')).toBeInTheDocument();
    expect(screen.getByText('asha.verma@example.com')).toBeInTheDocument();
    for (const name of [
      'Edit About you',
      'Add job',
      'Edit Skills',
      'Remove job IT Support Engineer',
      'Looks good',
    ]) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });
});

describe('profile helpers', () => {
  it('counts unconfirmed facts and the entries a proposal would add', () => {
    const current = profileData();
    expect(countUnconfirmed(current)).toBe(3);
    const proposal = profileData();
    proposal.roles.push({ ...proposal.roles[0]!, id: 'role-9', start: '2015-01', end: '2019-02' });
    proposal.languages.push({
      id: 'lang-1',
      origin: 'extracted',
      confirmed: false,
      confidence: null,
      evidence: [],
      name: 'Hindi',
      proficiency: null,
    });
    expect(countNewItems(current, proposal)).toMatchObject({ roles: 1, languages: 1, skills: 0, total: 2 });
  });
});

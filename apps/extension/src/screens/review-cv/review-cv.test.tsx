// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import { ReviewCvScreen } from '.';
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
  data.headline = extracted('IT Support Engineer', 0.61, 'IT Support Engineer with 6 years');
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
  if (pathname === `/v1/resumes/${CV_ID}/select`) {
    backend.resumes = backend.resumes.map((item) => ({ ...item, isActive: item.id === CV_ID }));
    return json(200, { activeCvId: CV_ID });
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
    resumes: [resume()],
    profile: { draft: revision(profileData(), 3), approved: null, activeCvId: null, pendingProposals: [] },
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
const fileInput = (): HTMLInputElement => screen.getByLabelText('Choose a PDF or DOCX file');
const uploads = (): FakeApi['requests'] =>
  api.to('/v1/resumes').filter((request) => request.method === 'POST');
const draftBodies = (): { data: ProfileData; expectedVersion: number | null }[] =>
  api
    .to('/v1/profile/draft')
    .map((request) => request.body as { data: ProfileData; expectedVersion: number | null });

describe('Review CV: upload and files', () => {
  it('loading, then the empty state with the upload limit and a manual path', async () => {
    backend.resumes = [];
    backend.profile = { draft: null, approved: null, activeCvId: null, pendingProposals: [] };
    renderInShell(<ReviewCvScreen />);

    expect(screen.getByRole('heading', { name: 'Upload your CV' })).toBeInTheDocument();
    expect(screen.getByText(/PDF or DOCX, up to 10 MB/)).toBeInTheDocument();
    expect(screen.getAllByRole('status').some((node) => node.textContent?.includes('Loading'))).toBe(true);

    expect(await screen.findByRole('heading', { name: 'No CV uploaded yet' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'No profile yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enter my details manually' })).toBeEnabled();
    expect(fileInput()).toHaveAttribute('accept', expect.stringContaining('.docx'));
  });

  it('error: shows the message of the error envelope and retries', async () => {
    backend.overrides.set('GET /v1/resumes', () =>
      apiError(503, 'service_unavailable', 'Storage is not reachable.'),
    );
    renderInShell(<ReviewCvScreen />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your CV files could not be loaded');
    expect(alert).toHaveTextContent('Storage is not reachable.');

    backend.overrides.clear();
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('asha-verma-cv.pdf')).toBeInTheDocument();
  });

  it('uploads a chosen file as the multipart "file" part and lists it with its status', async () => {
    const { shell } = renderInShell(<ReviewCvScreen />);
    await screen.findByText('asha-verma-cv.pdf');

    await userEvent.upload(fileInput(), pdf());

    await waitFor(() => expect(uploads()).toHaveLength(1));
    const sent = (uploads()[0]?.body as FormData).get('file') as File;
    expect(sent.name).toBe('new-cv.pdf');
    expect(sent.size).toBe(2048);

    const versions = screen.getByRole('list', { name: 'Your CV versions' });
    expect(await within(versions).findByText('new-cv.pdf')).toBeInTheDocument();
    expect(within(versions).getByText('Waiting to be checked')).toBeInTheDocument();
    expect(within(versions).getByText(/waiting for its safety check/)).toBeInTheDocument();
    expect(shell.refreshMe).toHaveBeenCalled();
  });

  it('refuses a wrong type and an oversized file before sending anything', async () => {
    renderInShell(<ReviewCvScreen />);
    await screen.findByText('asha-verma-cv.pdf');
    const drop = fileInput().closest('.jaa-rc-drop') as HTMLElement;

    fireEvent.drop(drop, {
      dataTransfer: { files: [new File(['hello'], 'cv.txt', { type: 'text/plain' })] },
    });
    expect(await screen.findByText(/Only PDF and DOCX files can be uploaded/)).toBeInTheDocument();

    const big = pdf('huge.pdf', 16);
    Object.defineProperty(big, 'size', { value: MAX_CV_BYTES + 1 });
    fireEvent.drop(drop, { dataTransfer: { files: [big] } });
    expect(await screen.findByText(/larger than the upload limit/)).toBeInTheDocument();

    expect(uploads()).toHaveLength(0);
    expect(screen.getAllByText('Not uploaded')).toHaveLength(2);
  });

  it('uploads a dropped DOCX file', async () => {
    renderInShell(<ReviewCvScreen />);
    await screen.findByText('asha-verma-cv.pdf');
    const drop = fileInput().closest('.jaa-rc-drop') as HTMLElement;
    const docx = new File([new Uint8Array(64)], 'cv.DOCX');

    fireEvent.dragEnter(drop, { dataTransfer: { files: [docx] } });
    expect(drop).toHaveClass('jaa-rc-drop--active');
    fireEvent.drop(drop, { dataTransfer: { files: [docx] } });

    await waitFor(() => expect(uploads()).toHaveLength(1));
    expect(drop).not.toHaveClass('jaa-rc-drop--active');
  });

  it('shows the server message when the upload is rejected', async () => {
    backend.overrides.set('POST /v1/resumes', () =>
      apiError(415, 'file_unrecognized', 'This file is not a real PDF or DOCX document.'),
    );
    renderInShell(<ReviewCvScreen />);
    await screen.findByText('asha-verma-cv.pdf');

    await userEvent.upload(fileInput(), pdf('renamed.pdf'));

    const list = await screen.findByRole('list', { name: 'Uploads from this visit' });
    expect(await within(list).findByRole('alert')).toHaveTextContent(
      'This file is not a real PDF or DOCX document.',
    );
    expect(within(list).getByText('Upload failed')).toBeInTheDocument();
  });

  it('polls while a file is being read, then reloads the profile', async () => {
    timing.pollMs = 25;
    backend.resumes = [resume({ status: 'parsing', parsedAt: null })];
    backend.profile = { draft: null, approved: null, activeCvId: null, pendingProposals: [] };
    const { shell } = renderInShell(<ReviewCvScreen />);

    expect(await screen.findByText('Reading your CV')).toBeInTheDocument();
    backend.resumes = [resume()];
    backend.profile = { ...backend.profile, draft: revision(profileData(), 1) };

    expect(await screen.findByText('Read')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Contact details' })).toBeInTheDocument();
    expect(shell.refreshMe).toHaveBeenCalled();
    expect(api.to('/v1/profile').length).toBeGreaterThanOrEqual(2);
  });

  it('has an actionable message for every reject and manual reason', () => {
    for (const statusReason of CV_REJECT_REASONS) {
      const message = resumeMessage({
        status: 'rejected',
        statusReason,
        actionable: { message: '', canFinishManually: false, canReplace: true },
      });
      expect(message, statusReason).toMatch(/upload/i);
    }
    for (const statusReason of CV_MANUAL_REASONS) {
      const message = resumeMessage({
        status: 'needs_manual',
        statusReason,
        actionable: { message: '', canFinishManually: true, canReplace: true },
      });
      expect(message, statusReason).toContain('Upload a text-based file or finish manually.');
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
  });

  it('a scanned CV offers the manual path, and the first manual entry creates the draft', async () => {
    backend.resumes = [
      resume({
        status: 'needs_manual',
        statusReason: 'scanned_no_text',
        parsedAt: null,
        actionable: { message: '', canFinishManually: true, canReplace: true },
      }),
    ];
    backend.profile = { draft: null, approved: null, activeCvId: null, pendingProposals: [] };
    renderInShell(<ReviewCvScreen />);

    expect(
      await screen.findByText(/no text could be read from it\. Upload a text-based file or finish manually/),
    ).toBeInTheDocument();
    expect(screen.getByText('Could not be read')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Upload a different file' }));
    expect(fileInput()).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: 'Finish manually' }));
    expect(screen.getByText('Manual entry, nothing saved yet')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Add role' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save role' }));
    expect(screen.getByText('Enter the job title.')).toBeInTheDocument();
    expect(api.to('/v1/profile/draft')).toHaveLength(0);

    await userEvent.type(screen.getByRole('textbox', { name: /Job title/ }), 'Network Engineer');
    await userEvent.type(screen.getByRole('textbox', { name: /Role start month/ }), '2020-13');
    await userEvent.click(screen.getByRole('button', { name: 'Save role' }));
    expect(
      screen.getByText(/Year and month as YYYY-MM/, { selector: '.jaa-field-error' }),
    ).toBeInTheDocument();

    const start = screen.getByRole('textbox', { name: /Role start month/ });
    await userEvent.clear(start);
    await userEvent.type(start, '2020-01');
    await userEvent.click(screen.getByRole('checkbox', { name: 'I work here now' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save role' }));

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
    expect(screen.getByText('Draft, not approved yet')).toBeInTheDocument();
  });

  it('"Use this CV" selects explicitly and Download goes through the authorised route', async () => {
    const saved = captureDownloads();
    const { shell } = renderInShell(<ReviewCvScreen />);
    const versions = await screen.findByRole('list', { name: 'Your CV versions' });
    expect(within(versions).queryByText('Active CV')).toBeNull();

    await userEvent.click(within(versions).getByRole('button', { name: 'Use this CV (version 1)' }));
    expect(await within(versions).findByText('Active CV')).toBeInTheDocument();
    expect(api.to(`/v1/resumes/${CV_ID}/select`)[0]?.method).toBe('POST');
    expect(shell.refreshMe).toHaveBeenCalled();
    expect(within(versions).queryByRole('button', { name: /Use this CV/ })).toBeNull();

    await userEvent.click(within(versions).getByRole('button', { name: 'Download version 1' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.name).toBe('asha-verma-cv.pdf');
    const [download] = api.to(`/v1/resumes/${CV_ID}/download`);
    expect(download?.headers.get('Authorization')).toBe('Bearer jaa_at_g1');
  });
});

describe('Review CV: the CV that is used', () => {
  it('warns next to "Approve profile" while no CV is chosen, and stops once one is', async () => {
    renderInShell(<ReviewCvScreen />);
    const versions = await screen.findByRole('list', { name: 'Your CV versions' });
    const warning = await screen.findByText('No CV is chosen yet');
    expect(warning.closest('[role="status"]')).toHaveTextContent(
      'Approving your profile does not choose a CV. Press "Use this CV"',
    );
    // It sits directly before the approval card.
    const approve = screen.getByRole('region', { name: 'Confirm and approve' });
    expect(warning.closest('[role="status"]')?.nextElementSibling).toBe(approve);

    await userEvent.click(within(versions).getByRole('button', { name: 'Use this CV (version 1)' }));
    await waitFor(() => expect(screen.queryByText('No CV is chosen yet')).toBeNull());
  });

  it('says that a readable file is still needed when none was read', async () => {
    backend.resumes = [resume({ status: 'needs_manual', statusReason: 'scanned' })];
    renderInShell(<ReviewCvScreen />);
    expect(await screen.findByText('No CV file has been read yet')).toBeInTheDocument();
    expect(screen.queryByText('No CV is chosen yet')).toBeNull();
  });

  it('does not warn once the server reports setup as complete', async () => {
    backend.resumes = [resume({ isActive: true })];
    renderInShell(<ReviewCvScreen />, {
      me: makeMe({
        hasParsedCv: true,
        activeCvId: CV_ID,
        hasApprovedProfile: true,
        questionnaireComplete: true,
        complete: true,
      }),
    });
    await screen.findByRole('region', { name: 'Confirm and approve' });
    expect(screen.queryByText(/No CV/)).toBeNull();
  });
});

describe('Review CV: profile', () => {
  it('shows each section with evidence snippets, confidence and confirmation status in words', async () => {
    renderInShell(<ReviewCvScreen />);

    const email = await screen.findByRole('group', { name: 'Email' });
    expect(email).toHaveTextContent('asha.verma@example.com');
    expect(email).toHaveTextContent('Needs your confirmation');
    expect(email).toHaveTextContent('From your CV');
    expect(email).toHaveTextContent('Confidence: High (92%)');
    const snippets = within(email).getByRole('list', { name: 'Evidence for Email', hidden: true });
    expect(snippets).toHaveTextContent('asha.verma@example.com | Dubai');
    expect(snippets).toHaveTextContent('CV, page 1, line 2');

    expect(screen.getByRole('group', { name: 'Full name' })).toHaveTextContent('Confirmed');
    expect(screen.getByRole('group', { name: 'Headline' })).toHaveTextContent('Confidence: Medium (61%)');
    expect(screen.getByRole('group', { name: 'Phone' })).toHaveTextContent('Not provided');

    const roles = screen.getByRole('region', { name: /Work experience/ });
    expect(roles).toHaveTextContent('Acme Gulf LLC · Dubai');
    expect(roles).toHaveTextContent(formatPeriod('2019-03', 'present'));
    expect(roles).toHaveTextContent('Not counted towards total experience: No start month could be read.');
    expect(roles).toHaveTextContent('No supporting text was found in the CV for this.');
    for (const name of ['Links', 'Skills', 'Education', 'Certifications', 'Languages']) {
      expect(screen.getByRole('region', { name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
    // Plain text only: nothing from the CV becomes a link.
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('edits a field inline with the keyboard and saves the draft with the expected version', async () => {
    renderInShell(<ReviewCvScreen />);
    const edit = await screen.findByRole('button', { name: 'Edit Email' });

    edit.focus();
    await userEvent.keyboard('{Enter}');
    // The focus moves into the editor, so typing can start at once.
    const box = screen.getByRole('textbox', { name: 'Email' });
    expect(box).toHaveFocus();
    await userEvent.keyboard('{Control>}a{/Control}asha@verma.example');
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Save Email' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(draftBodies()).toHaveLength(1));
    const [body] = draftBodies();
    expect(body?.expectedVersion).toBe(3);
    expect(body?.data.contact.email).toMatchObject({
      value: 'asha@verma.example',
      origin: 'user',
      confirmed: true,
    });
    expect(body?.data.contact.fullName.value).toBe('Asha Verma');
    expect(await screen.findByRole('group', { name: 'Email' })).toHaveTextContent('asha@verma.example');
    expect(api.to('/v1/profile/draft')[0]?.method).toBe('PUT');
    // ... and returns to the control that opened the editor.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Email' })).toHaveFocus());
  });

  it('keeps the keyboard focus through adding, editing and removing a list item', async () => {
    renderInShell(<ReviewCvScreen />);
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
    // The safe choice gets the focus; Escape-free and one key press away from either answer.
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove language Hindi' })).toHaveFocus());
    expect(draftBodies()).toHaveLength(1);
  });

  it('confirms one item, and a whole section, without changing the values', async () => {
    backend.profile.draft!.data.skills.push({
      id: 'skill-2',
      origin: 'extracted',
      confirmed: false,
      confidence: 0.7,
      evidence: [],
      skillId: 'cisco',
      label: 'Cisco',
    });
    backend.profile.draft!.data.skills[0]!.confirmed = false;
    renderInShell(<ReviewCvScreen />);

    await userEvent.click(await screen.findByRole('button', { name: 'Confirm role IT Support Engineer' }));
    await waitFor(() => expect(draftBodies()).toHaveLength(1));
    expect(draftBodies()[0]?.data.roles[0]).toMatchObject({
      id: 'role-1',
      title: 'IT Support Engineer',
      confirmed: true,
      origin: 'extracted',
    });
    expect(draftBodies()[0]?.expectedVersion).toBe(3);

    await userEvent.click(await screen.findByRole('button', { name: 'Confirm all 2 in Skills' }));
    await waitFor(() => expect(draftBodies()).toHaveLength(2));
    expect(draftBodies()[1]?.expectedVersion).toBe(4);
    expect(draftBodies()[1]?.data.skills.map((skill) => skill.confirmed)).toEqual([true, true]);
  });

  it('removes an item only after a second step', async () => {
    renderInShell(<ReviewCvScreen />);

    await userEvent.click(await screen.findByRole('button', { name: 'Remove skill Fortinet' }));
    expect(draftBodies()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove skill Fortinet' }));

    await waitFor(() => expect(draftBodies()).toHaveLength(1));
    expect(draftBodies()[0]?.data.skills).toEqual([]);
  });

  it('shows the server message on a version conflict and offers a reload', async () => {
    backend.overrides.set('PUT /v1/profile/draft', () =>
      apiError(409, 'version_conflict', 'Your profile was changed somewhere else. Reload it and try again.'),
    );
    renderInShell(<ReviewCvScreen />);

    await userEvent.click(await screen.findByRole('button', { name: 'Confirm Email' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your change was not saved');
    expect(alert).toHaveTextContent('Your profile was changed somewhere else. Reload it and try again.');
    const before = api.to('/v1/profile').length;
    await userEvent.click(within(alert).getByRole('button', { name: 'Reload the profile' }));
    await waitFor(() => expect(api.to('/v1/profile').length).toBe(before + 1));
  });

  it('shows the counted periods and not-counted roles, and approves with the overridden total', async () => {
    const { shell } = renderInShell(<ReviewCvScreen />);

    const suggestion = await screen.findByRole('region', { name: 'Total experience (suggestion)' });
    expect(suggestion).toHaveTextContent('7 years 9 months');
    expect(suggestion).toHaveTextContent('(93 months)');
    expect(within(suggestion).getByRole('list', { name: 'Counted periods' })).toHaveTextContent(
      `IT Support Engineer at Acme Gulf LLC: ${formatPeriod('2019-03', '2026-11')}`,
    );
    expect(within(suggestion).getByRole('list', { name: 'Not counted' })).toHaveTextContent(
      'Freelance technician: No start month could be read.',
    );

    const approve = screen.getByRole('region', { name: 'Confirm and approve' });
    expect(approve).toHaveTextContent('Total experience not confirmed yet');
    expect(approve).toHaveTextContent(/3 entries still need your confirmation/);
    const years = within(approve).getByRole('spinbutton', { name: 'My total experience: years' });
    const months = within(approve).getByRole('spinbutton', { name: 'My total experience: months' });
    expect(years).toHaveValue(7);
    expect(months).toHaveValue(9);

    await userEvent.clear(months);
    await userEvent.type(months, '14');
    await userEvent.click(within(approve).getByRole('button', { name: 'Approve profile' }));
    expect(within(approve).getByText(/Months must be between 0 and 11/)).toBeInTheDocument();
    expect(api.to('/v1/profile/approve')).toHaveLength(0);

    await userEvent.clear(years);
    await userEvent.type(years, '6');
    await userEvent.clear(months);
    await userEvent.type(months, '8');
    await userEvent.click(within(approve).getByRole('button', { name: 'Approve profile' }));

    await waitFor(() => expect(api.to('/v1/profile/approve')).toHaveLength(1));
    expect(api.to('/v1/profile/approve')[0]?.body).toEqual({ expectedVersion: 3, confirmedTotalMonths: 80 });
    expect(await screen.findByText('Profile approved')).toBeInTheDocument();
    expect(shell.refreshMe).toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Continue to Preferences' }));
    expect(shell.navigate).toHaveBeenCalledWith('preferences');
  });

  it('keeps an already confirmed total unless the candidate replaces it', async () => {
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
    renderInShell(<ReviewCvScreen />);

    const approve = await screen.findByRole('region', { name: 'Confirm and approve' });
    expect(await within(approve).findByText('Confirmed total')).toBeInTheDocument();
    expect(approve).toHaveTextContent('7 years (84 months)');
    expect(within(approve).getByRole('checkbox', { name: /Replace my confirmed total/ })).not.toBeChecked();

    await userEvent.click(within(approve).getByRole('button', { name: 'Approve profile' }));
    await waitFor(() => expect(api.to('/v1/profile/approve')).toHaveLength(1));
    expect(api.to('/v1/profile/approve')[0]?.body).toEqual({
      expectedVersion: 3,
      confirmedTotalMonths: null,
    });
  });

  it('proposal from a later upload: keep or take per field, add new items', async () => {
    const proposed = profileData();
    proposed.contact.fullName = extracted('Asha V. Verma', 0.9, 'ASHA V. VERMA');
    proposed.contact.phone = extracted('+971 50 000 0000', 0.8, '+971 50 000 0000');
    proposed.headline = extracted('Senior IT Support Engineer', 0.7, 'Senior IT Support Engineer');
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
    };
    backend.profile.pendingProposals = [
      { extractionId: EXTRACTION_ID, resumeId: CV2_ID, createdAt: '2026-12-05T10:00:00.000Z' },
    ];
    renderInShell(<ReviewCvScreen />);

    const card = await screen.findByRole('region', { name: 'Changes proposed by asha-2026.docx' });
    expect(await within(card).findByText(/Two columns were detected/)).toBeInTheDocument();
    const name = within(card).getByRole('group', { name: 'Full name' });
    expect(within(name).getByRole('radio', { name: 'Keep: Asha Verma' })).toBeChecked();
    // An empty field takes the proposal by default.
    expect(within(card).getByRole('radio', { name: 'Take from the new CV: +971 50 000 0000' })).toBeChecked();
    expect(within(card).queryByRole('group', { name: 'Email' })).toBeNull();
    expect(within(card).getByRole('checkbox', { name: 'Add the new entries: 1 skill' })).toBeChecked();

    await userEvent.click(within(name).getByRole('radio', { name: 'Take from the new CV: Asha V. Verma' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Apply my choices' }));

    const path = `/v1/profile/proposals/${EXTRACTION_ID}/apply`;
    await waitFor(() => expect(api.to(path)).toHaveLength(1));
    expect(api.to(path)[0]?.body).toEqual({
      takeFields: ['contact.fullName', 'contact.phone'],
      addNewItems: true,
    });
    await waitFor(() => expect(screen.queryByRole('region', { name: /Changes proposed/ })).toBeNull());
  });

  it('dismisses a proposal through its own route', async () => {
    backend.extraction = {
      extractionId: EXTRACTION_ID,
      proposalStatus: 'pending',
      data: profileData(),
      warnings: [],
    };
    backend.profile.pendingProposals = [
      { extractionId: EXTRACTION_ID, resumeId: CV2_ID, createdAt: '2026-12-05T10:00:00.000Z' },
    ];
    renderInShell(<ReviewCvScreen />);

    const card = await screen.findByRole('region', { name: /Changes proposed by a newer CV/ });
    expect(
      await within(card).findByText(/adds nothing that is not already in your profile/),
    ).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Dismiss this proposal' }));

    const path = `/v1/profile/proposals/${EXTRACTION_ID}/dismiss`;
    await waitFor(() => expect(api.to(path)).toHaveLength(1));
    expect(api.to(path)[0]?.method).toBe('POST');
  });

  it('with no profile yet, the first proposal can start it', async () => {
    backend.extraction = {
      extractionId: EXTRACTION_ID,
      proposalStatus: 'pending',
      data: profileData(),
      warnings: [],
    };
    backend.profile = {
      draft: null,
      approved: null,
      activeCvId: null,
      pendingProposals: [
        { extractionId: EXTRACTION_ID, resumeId: CV2_ID, createdAt: '2026-12-05T10:00:00.000Z' },
      ],
    };
    renderInShell(<ReviewCvScreen />);

    const card = await screen.findByRole('region', { name: /Details read from/ });
    await userEvent.click(await within(card).findByRole('button', { name: 'Start my profile from this CV' }));

    const path = `/v1/profile/proposals/${EXTRACTION_ID}/apply`;
    await waitFor(() => expect(api.to(path)).toHaveLength(1));
    expect(api.to(path)[0]?.body).toEqual({
      takeFields: ['contact.fullName', 'contact.email', 'headline'],
      addNewItems: true,
    });
  });

  it('offline: loaded data stays visible and everything that writes is disabled', async () => {
    const harness = renderInShell(<ReviewCvScreen />);
    await screen.findByRole('group', { name: 'Email' });

    harness.setShell({ online: false });

    expect(screen.getByText(/You are offline\. What is already loaded stays visible/)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Email' })).toHaveTextContent('asha.verma@example.com');
    expect(fileInput()).toBeDisabled();
    for (const name of [
      'Edit Email',
      'Confirm Email',
      'Use this CV (version 1)',
      'Download version 1',
      'Add role',
      'Approve profile',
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

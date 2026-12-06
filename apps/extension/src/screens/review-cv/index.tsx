import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ItemMeta, ProfileData, ProfileState } from '@jaa/contracts';
import type { CvAssetStatus, ProfileScalarPath } from '@jaa/contracts/enums';
import { Badge, Banner, Button, EmptyState, ErrorState, errorMessage, Skeleton } from '../../components';
import { isApiError } from '../../lib/api-client';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { invalidateQueries, setQueryData } from '../../state/query';
import { useShell } from '../../state/shell';
import { ApproveCard, ExperienceSummary } from './experience';
import { LocationFact, ScalarFact } from './fact';
import { ItemSection } from './item-section';
import {
  CERTIFICATION_SPEC,
  EDUCATION_SPEC,
  LANGUAGE_SPEC,
  LINK_SPEC,
  ROLE_SPEC,
  SKILL_SPEC,
} from './item-specs';
import {
  emptyProfile,
  SCALAR_LABELS,
  withConfirmed,
  withLocation,
  withText,
  type ListKey,
  type TextScalarPath,
} from './profile-data';
import { ProposalCard } from './proposals';
import { ResumeList } from './resume-list';
import { isProcessing, STATUS_LABELS, timing } from './resume-messages';
import { UploadCard } from './upload';
import './review-cv.css';

const FILE_INPUT_ID = 'jaa-rc-file-input';
const PROFILE_HEADING_ID = 'jaa-rc-profile';

/**
 * Review CV: upload, per-file status, CV versions with the explicit active choice, the extracted
 * profile with evidence and confidence, inline editing and per-item confirmation, the experience
 * suggestion, proposals from later uploads, the manual-entry path, and "Approve profile".
 * The app shell (src/sidepanel/App.tsx) imports `ReviewCvScreen` from this path.
 */
export function ReviewCvScreen(): ReactNode {
  const { me, online, refreshMe } = useShell();
  const resumes = useApiQuery('resumeList', undefined, {
    // Re-read the list while a file is still being checked or read.
    pollMs: (data) =>
      data?.items.some((resume) => isProcessing(resume.status)) === true ? timing.pollMs : false,
  });
  const profile = useApiQuery('profileGet');
  const answers = useApiQuery('answersList');
  const [manual, setManual] = useState(false);

  // A file that finished processing may have produced a profile draft or a proposal.
  const seen = useRef(new Map<string, CvAssetStatus>());
  const items = resumes.data?.items;
  useEffect(() => {
    if (items === undefined) return;
    let finished = false;
    for (const resume of items) {
      const before = seen.current.get(resume.id);
      if (before !== undefined && isProcessing(before) && !isProcessing(resume.status)) {
        finished = true;
        announce(`${resume.filename}: ${STATUS_LABELS[resume.status].label}`);
      }
      seen.current.set(resume.id, resume.status);
    }
    if (finished) {
      invalidateQueries(queryKey('profileGet'));
      refreshMe();
    }
  }, [items, refreshMe]);

  const startManual = (): void => {
    setManual(true);
    announce('Manual entry started. Add your details in the profile section.');
    // After the editor has rendered.
    setTimeout(() => document.getElementById(PROFILE_HEADING_ID)?.focus(), 0);
  };

  // Uploading never selects a CV and approving the profile does not either: say so where the
  // candidate approves, or setup ends one step short with nothing asking for that step.
  const cvChosen = items?.some((resume) => resume.isActive) ?? me.onboarding.activeCvId !== null;
  const cvReadable = items?.some((resume) => resume.status === 'parsed') ?? me.onboarding.hasParsedCv;
  const cvNotice =
    cvChosen || me.onboarding.complete ? null : (
      <Banner tone="warning" title={cvReadable ? 'No CV is chosen yet' : 'No CV file has been read yet'}>
        {cvReadable
          ? 'Approving your profile does not choose a CV. Press "Use this CV" next to a file under Your CV versions.'
          : 'Upload a PDF or DOCX that can be read, then press "Use this CV" next to it under Your CV versions.'}{' '}
        Find Jobs and Review Queue stay closed until a CV is chosen.
      </Banner>
    );

  const total = answers.data?.items.find((record) => record.key === 'experience.total');
  const confirmedMonths =
    total !== undefined && total.key === 'experience.total' && total.state === 'answered'
      ? (total.value?.months ?? null)
      : null;

  return (
    <div className="jaa-stack">
      <h2>Review CV</h2>
      {online ? null : (
        <p className="jaa-hint" role="status">
          You are offline. What is already loaded stays visible; uploading and saving are switched off.
        </p>
      )}

      <UploadCard
        inputId={FILE_INPUT_ID}
        disabled={!online}
        onUploaded={() => {
          invalidateQueries(queryKey('resumeList'));
          refreshMe();
        }}
      />

      <section className="jaa-stack jaa-stack--tight" aria-labelledby="jaa-rc-versions">
        <h3 id="jaa-rc-versions">Your CV versions</h3>
        {resumes.data === undefined ? (
          resumes.status === 'error' ? (
            <ErrorState
              error={resumes.error}
              title="Your CV files could not be loaded"
              onRetry={resumes.refetch}
              retryDisabled={!online}
            />
          ) : (
            <Skeleton lines={2} label="Loading your CV files" />
          )
        ) : resumes.data.items.length === 0 ? (
          <EmptyState
            title="No CV uploaded yet"
            description="Upload a PDF or DOCX above. If you have no file that can be read, you can enter your details yourself."
          />
        ) : (
          <ResumeList
            resumes={resumes.data.items}
            disabled={!online}
            onFinishManually={startManual}
            onReplace={() => document.getElementById(FILE_INPUT_ID)?.focus()}
            onActiveChanged={refreshMe}
          />
        )}
      </section>

      <section className="jaa-stack" aria-labelledby={PROFILE_HEADING_ID}>
        <h3 id={PROFILE_HEADING_ID} tabIndex={-1}>
          Your profile
        </h3>
        {profile.data === undefined ? (
          profile.status === 'error' ? (
            <ErrorState
              error={profile.error}
              title="Your profile could not be loaded"
              onRetry={profile.refetch}
              retryDisabled={!online}
            />
          ) : (
            <Skeleton lines={5} label="Loading your profile" />
          )
        ) : (
          <ProfileArea
            state={profile.data}
            manual={manual}
            onStartManual={startManual}
            filenameOf={(resumeId) => items?.find((resume) => resume.id === resumeId)?.filename ?? null}
            confirmedMonths={confirmedMonths}
            cvNotice={cvNotice}
          />
        )}
      </section>
    </div>
  );
}

interface ProfileAreaProps {
  state: ProfileState;
  manual: boolean;
  onStartManual: () => void;
  filenameOf: (resumeId: string) => string | null;
  confirmedMonths: number | null;
  /** Shown next to "Approve profile" while no CV is chosen. */
  cvNotice: ReactNode;
}

function ProfileArea({
  state,
  manual,
  onStartManual,
  filenameOf,
  confirmedMonths,
  cvNotice,
}: ProfileAreaProps): ReactNode {
  const { online } = useShell();
  const revision = state.draft ?? state.approved;
  const stored = revision?.data ?? null;

  return (
    <>
      {state.pendingProposals.map((proposal) => (
        <ProposalCard
          key={proposal.extractionId}
          proposal={proposal}
          current={stored}
          filename={filenameOf(proposal.resumeId)}
          disabled={!online}
        />
      ))}
      {stored === null && !manual ? (
        <EmptyState
          title="No profile yet"
          description={
            state.pendingProposals.length > 0
              ? 'Start from the details read from your CV above, or enter everything yourself.'
              : 'Your profile appears here once a CV has been read. If no file can be read, enter your details yourself.'
          }
          action={
            <Button onClick={onStartManual} disabled={!online}>
              Enter my details manually
            </Button>
          }
        />
      ) : (
        <ProfileEditor state={state} stored={stored} confirmedMonths={confirmedMonths} cvNotice={cvNotice} />
      )}
    </>
  );
}

function ProfileEditor({
  state,
  stored,
  confirmedMonths,
  cvNotice,
}: {
  state: ProfileState;
  /** null: the manual-entry path before its first save. */
  stored: ProfileData | null;
  confirmedMonths: number | null;
  cvNotice: ReactNode;
}): ReactNode {
  const { me, online, refreshMe, navigate } = useShell();
  const [blank] = useState(emptyProfile);
  const data = stored ?? blank;
  const save = useApiMutation('profileSaveDraft');
  const disabled = !online || save.isPending;

  const saveData = async (next: ProfileData, announcement: string): Promise<boolean> => {
    const result = await save.run({ body: { data: next, expectedVersion: state.draft?.version ?? null } });
    if (!result.ok) {
      announce('The change was not saved');
      return false;
    }
    // The server's answer is the truth (it decides provenance and recomputes the experience suggestion).
    setQueryData(queryKey('profileGet', {}), { ...state, draft: result.data });
    announce(announcement);
    return true;
  };

  const text = (
    path: TextScalarPath,
    options: { type?: 'text' | 'email' | 'tel'; multiline?: boolean; maxLength: number },
  ): ReactNode => {
    const label = SCALAR_LABELS[path];
    const field =
      path === 'contact.fullName'
        ? data.contact.fullName
        : path === 'contact.email'
          ? data.contact.email
          : path === 'contact.phone'
            ? data.contact.phone
            : path === 'headline'
              ? data.headline
              : data.summary;
    return (
      <ScalarFact
        label={label}
        field={field}
        disabled={disabled}
        {...options}
        onSave={(value) => saveData(withText(data, path, value), `Saved ${label}`)}
        onConfirm={() => void confirm(path)}
      />
    );
  };
  const confirm = (path: ProfileScalarPath): Promise<boolean> =>
    saveData(withConfirmed(data, path), `Confirmed ${SCALAR_LABELS[path]}`);

  const list = <K extends ListKey>(key: K) => ({
    items: data[key],
    disabled,
    onChange: (next: ProfileData[K], announcement: string) =>
      saveData({ ...data, [key]: next }, announcement),
  });
  const notCounted = (role: ItemMeta): string | null => {
    const entry = data.experience.notCounted.find((candidate) => candidate.roleId === role.id);
    return entry === undefined ? null : `Not counted towards total experience: ${entry.reason}`;
  };

  return (
    <>
      <p>
        {state.draft !== null ? (
          <Badge tone="warning">Draft, not approved yet</Badge>
        ) : state.approved !== null ? (
          <Badge tone="success">Approved profile</Badge>
        ) : (
          <Badge tone="info">Manual entry, nothing saved yet</Badge>
        )}{' '}
        <span className="jaa-hint">
          Every change is saved to your draft as soon as you save or confirm it.
        </span>
      </p>

      {save.error === undefined ? null : (
        <Banner
          tone="danger"
          title="Your change was not saved"
          action={
            isApiError(save.error, 'version_conflict') ? (
              <Button
                size="sm"
                onClick={() => {
                  save.reset();
                  invalidateQueries(queryKey('profileGet'));
                }}
              >
                Reload the profile
              </Button>
            ) : undefined
          }
          onDismiss={save.reset}
        >
          {errorMessage(save.error)}
        </Banner>
      )}

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-rc-contact">
        <h3 id="jaa-rc-contact">Contact details</h3>
        {text('contact.fullName', { maxLength: 200 })}
        {text('contact.email', { type: 'email', maxLength: 254 })}
        {text('contact.phone', { type: 'tel', maxLength: 40 })}
        <LocationFact
          field={data.contact.location}
          disabled={disabled}
          onSave={(value) => saveData(withLocation(data, value), 'Saved Location')}
          onConfirm={() => void confirm('contact.location')}
        />
      </section>

      <ItemSection
        title="Links"
        singular="link"
        idPrefix="jaa-rc-links"
        emptyText="No links listed."
        {...LINK_SPEC}
        items={data.contact.links}
        disabled={disabled}
        onChange={(links, announcement) =>
          saveData({ ...data, contact: { ...data.contact, links } }, announcement)
        }
      />

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-rc-about">
        <h3 id="jaa-rc-about">Headline and summary</h3>
        {text('headline', { maxLength: 300 })}
        {text('summary', { multiline: true, maxLength: 4000 })}
      </section>

      <ItemSection
        title="Work experience"
        singular="role"
        idPrefix="jaa-rc-roles"
        emptyText="No roles listed."
        {...ROLE_SPEC}
        {...list('roles')}
        note={notCounted}
      />
      <ItemSection
        title="Skills"
        singular="skill"
        idPrefix="jaa-rc-skills"
        emptyText="No skills listed."
        {...SKILL_SPEC}
        {...list('skills')}
      />
      <ItemSection
        title="Education"
        singular="education entry"
        idPrefix="jaa-rc-education"
        emptyText="No education listed."
        {...EDUCATION_SPEC}
        {...list('education')}
      />
      <ItemSection
        title="Certifications"
        singular="certification"
        idPrefix="jaa-rc-certifications"
        emptyText="No certifications listed."
        {...CERTIFICATION_SPEC}
        {...list('certifications')}
      />
      <ItemSection
        title="Languages"
        singular="language"
        idPrefix="jaa-rc-languages"
        emptyText="No languages listed."
        {...LANGUAGE_SPEC}
        {...list('languages')}
      />

      <ExperienceSummary data={data} />
      {cvNotice}
      <ApproveCard
        key={`${confirmedMonths ?? 'none'}:${data.experience.suggestedTotalMonths ?? 'none'}`}
        data={data}
        draft={state.draft}
        approved={state.approved}
        confirmedMonths={confirmedMonths}
        disabled={disabled}
        nextStep={
          me.onboarding.questionnaireComplete ? null : (
            <div>
              <Button variant="primary" onClick={() => navigate('preferences')}>
                Continue to Preferences
              </Button>
            </div>
          )
        }
        onApproved={refreshMe}
      />
    </>
  );
}

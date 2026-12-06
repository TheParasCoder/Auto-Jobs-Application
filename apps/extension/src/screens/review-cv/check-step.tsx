// Step 2 of setup: what we found, as clean cards (about you, experience, skills, education), one
// tap to edit a card, the total experience as one question, and "Looks good" to approve it all.
import { useState, type ReactNode } from 'react';
import type { ItemMeta, ProfileData, ProfileState } from '@jaa/contracts';
import {
  Banner,
  BigButton,
  Button,
  Card,
  Disclosure,
  EmptyState,
  ErrorState,
  errorMessage,
  Skeleton,
} from '../../components';
import { isApiError } from '../../lib/api-client';
import { formatDate } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { invalidateQueries, setQueryData } from '../../state/query';
import { useShell } from '../../state/shell';
import { AboutCard } from './about';
import { ExperienceQuestion, initialTotalChoice, totalForApproval, type TotalChoice } from './experience';
import { ItemSection } from './item-section';
import { CERTIFICATION_SPEC, EDUCATION_SPEC, LANGUAGE_SPEC, LINK_SPEC, ROLE_SPEC } from './item-specs';
import { emptyProfile, isEmptyProfile, type ListKey } from './profile-data';
import { isProcessing } from './resume-messages';
import { ProposalCard } from './proposals';
import { useResumeList } from './progress';
import { SkillsCard } from './skills';
import './review-cv.css';

export const PROFILE_HEADING_ID = 'jaa-rc-profile';

export interface CheckStepProps {
  /** The candidate chose to fill in by hand (no readable CV). */
  manual: boolean;
  onStartManual: () => void;
  /** After "Looks good": go on to step 3. */
  onApproved: () => void;
  /** "Next: your job wishes", when the details are already approved. */
  onNext: () => void;
  /** Back to step 1 (no CV chosen or read yet). */
  onOpenUpload: () => void;
}

export function CheckStep(props: CheckStepProps): ReactNode {
  const { online } = useShell();
  const profile = useApiQuery('profileGet');
  const answers = useApiQuery('answersList');
  const resumes = useResumeList();

  if (profile.data === undefined) {
    return profile.status === 'error' ? (
      <ErrorState
        error={profile.error}
        title="Your details could not be loaded"
        onRetry={profile.refetch}
        retryDisabled={!online}
      />
    ) : (
      <Skeleton lines={5} label="Loading your details" />
    );
  }

  const total = answers.data?.items.find((record) => record.key === 'experience.total');
  const confirmedMonths =
    total !== undefined && total.key === 'experience.total' && total.state === 'answered'
      ? (total.value?.months ?? null)
      : null;
  const items = resumes.data?.items;
  const state = profile.data;
  const stored = (state.draft ?? state.approved)?.data ?? null;
  const reading = items?.some((resume) => isProcessing(resume.status)) === true;
  const filenameOf = (resumeId: string): string | null =>
    items?.find((resume) => resume.id === resumeId)?.filename ?? null;

  return (
    <div className="jaa-stack">
      {online ? null : (
        <p className="jaa-hint" role="status">
          You are offline. You can look, but saving is off.
        </p>
      )}
      {state.pendingProposals.map((proposal) => (
        <ProposalCard
          key={proposal.extractionId}
          proposal={proposal}
          current={stored}
          filename={filenameOf(proposal.resumeId)}
          disabled={!online}
          onManual={stored === null && !props.manual ? props.onStartManual : undefined}
        />
      ))}
      {stored === null && !props.manual ? (
        state.pendingProposals.length > 0 ? null : reading ? (
          <Card tone="primary" icon="sparkle" title="Reading your CV…" level={3}>
            <p role="status">Your details show up here in a few seconds.</p>
          </Card>
        ) : (
          <EmptyState
            icon="file"
            title="No details yet"
            description="Upload your CV, or type your details yourself."
            action={
              <div className="jaa-row jaa-rc-center">
                <Button variant="primary" icon="upload" onClick={props.onOpenUpload}>
                  Upload my CV
                </Button>
                <Button onClick={props.onStartManual} disabled={!online}>
                  Fill in by hand
                </Button>
              </div>
            }
          />
        )
      ) : (
        <Details
          key={`${confirmedMonths ?? 'none'}:${stored?.experience.suggestedTotalMonths ?? 'none'}`}
          state={state}
          stored={stored}
          confirmedMonths={confirmedMonths}
          cvChosen={items?.some((resume) => resume.isActive) ?? null}
          cvReadable={items?.some((resume) => resume.status === 'parsed') ?? null}
          {...props}
        />
      )}
    </div>
  );
}

interface DetailsProps extends CheckStepProps {
  state: ProfileState;
  /** null: the hand-filled path before its first save. */
  stored: ProfileData | null;
  confirmedMonths: number | null;
  /** null while the CV list is not loaded. */
  cvChosen: boolean | null;
  cvReadable: boolean | null;
}

function Details({
  state,
  stored,
  confirmedMonths,
  cvChosen,
  cvReadable,
  onApproved,
  onNext,
  onOpenUpload,
}: DetailsProps): ReactNode {
  const { me, online, refreshMe } = useShell();
  const [blank] = useState(emptyProfile);
  const data = stored ?? blank;
  const save = useApiMutation('profileSaveDraft');
  const disabled = !online || save.isPending;
  const suggested = data.experience.suggestedTotalMonths;
  const [total, setTotal] = useState<TotalChoice>(() => initialTotalChoice(suggested, confirmedMonths));
  const [totalError, setTotalError] = useState<string | undefined>();
  const approve = useApiMutation('profileApprove', {
    invalidate: [queryKey('profileGet'), queryKey('answersList'), queryKey('questionnaireGet')],
    onSuccess: () => {
      announce('Your details are saved');
      refreshMe();
      onApproved();
    },
  });

  const saveData = async (next: ProfileData, announcement: string): Promise<boolean> => {
    approve.reset();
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

  const list = <K extends ListKey>(key: K) => ({
    items: data[key],
    disabled,
    onChange: (next: ProfileData[K], announcement: string) =>
      saveData({ ...data, [key]: next }, announcement),
  });
  const notCounted = (role: ItemMeta): string | null => {
    const entry = data.experience.notCounted.find((candidate) => candidate.roleId === role.id);
    return entry === undefined ? null : `Not counted in your total: ${entry.reason}`;
  };

  const looksGood = async (): Promise<void> => {
    if (state.draft === null) return;
    const months = totalForApproval(total, suggested, confirmedMonths);
    if ('error' in months) {
      setTotalError(months.error);
      announce('Not saved yet. Check your work experience.');
      return;
    }
    setTotalError(undefined);
    const result = await approve.run({
      body: { expectedVersion: state.draft.version, confirmedTotalMonths: months.months },
    });
    if (!result.ok) announce('Your details could not be saved');
  };

  // Approving never picks a CV: say so here, or setup ends one step short with nothing asking for it.
  const cvNotice =
    cvChosen !== false || me.onboarding.complete ? null : (
      <Card
        tone="warning"
        icon="file"
        level={3}
        title={cvReadable === true ? 'Pick the CV to send' : 'We still need your CV'}
      >
        <p>
          {cvReadable === true
            ? 'You have more than one CV. Choose the one we send.'
            : 'Upload a CV we can read. We send it with your applications.'}
        </p>
        <div>
          <Button size="sm" variant="secondary" iconEnd="arrow" onClick={onOpenUpload}>
            {cvReadable === true ? 'Choose my CV' : 'Upload my CV'}
          </Button>
        </div>
      </Card>
    );

  return (
    <>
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
                Load my details again
              </Button>
            ) : undefined
          }
          onDismiss={save.reset}
        >
          {errorMessage(save.error)}
        </Banner>
      )}

      <h3 id={PROFILE_HEADING_ID} className="jaa-visually-hidden" tabIndex={-1}>
        Your details
      </h3>
      <AboutCard data={data} disabled={disabled} onSave={saveData} />
      <ItemSection
        title="Work experience"
        icon="briefcase"
        tone="sky"
        singular="job"
        idPrefix="jaa-rc-roles"
        emptyText="No jobs yet. Add your jobs, newest first."
        {...ROLE_SPEC}
        {...list('roles')}
        note={notCounted}
      />
      <ExperienceQuestion
        suggested={suggested}
        confirmed={confirmedMonths}
        value={total}
        onChange={(next) => {
          setTotal(next);
          setTotalError(undefined);
        }}
        error={totalError}
        disabled={disabled}
      />
      <SkillsCard skills={data.skills} disabled={disabled} onChange={list('skills').onChange} />
      <ItemSection
        title="Education"
        icon="star"
        tone="violet"
        singular="school"
        idPrefix="jaa-rc-education"
        emptyText="No schools yet."
        {...EDUCATION_SPEC}
        {...list('education')}
      />
      <Disclosure summary="More details" hint="Certificates, languages and links">
        <div className="jaa-stack">
          <ItemSection
            title="Certificates"
            icon="check-circle"
            tone="teal"
            singular="certificate"
            idPrefix="jaa-rc-certifications"
            emptyText="No certificates yet."
            {...CERTIFICATION_SPEC}
            {...list('certifications')}
          />
          <ItemSection
            title="Languages"
            icon="info"
            tone="amber"
            singular="language"
            idPrefix="jaa-rc-languages"
            emptyText="No languages yet."
            {...LANGUAGE_SPEC}
            {...list('languages')}
          />
          <ItemSection
            title="Links"
            icon="external"
            tone="sky"
            singular="link"
            idPrefix="jaa-rc-links"
            emptyText="No links yet, like LinkedIn."
            {...LINK_SPEC}
            items={data.contact.links}
            disabled={disabled}
            onChange={(links, announcement) =>
              saveData({ ...data, contact: { ...data.contact, links } }, announcement)
            }
          />
        </div>
      </Disclosure>

      {cvNotice}

      {approve.error === undefined ? null : (
        <Banner tone="danger" title="Your details were not saved">
          {errorMessage(approve.error)}
        </Banner>
      )}
      {state.draft !== null ? (
        <div className="jaa-stack jaa-stack--tight">
          {state.approved === null ? null : (
            <p className="jaa-hint">You changed something. Tap Looks good to save it.</p>
          )}
          <BigButton
            icon="check"
            busy={approve.isPending}
            disabled={disabled || isEmptyProfile(data)}
            onClick={() => void looksGood()}
          >
            Looks good
          </BigButton>
          <p className="jaa-hint jaa-rc-center">You can change your details any time.</p>
        </div>
      ) : state.approved !== null ? (
        <div className="jaa-stack jaa-stack--tight">
          <p className="jaa-rc-saved" role="status">
            Your details are saved
            {state.approved.approvedAt === null ? '' : ` (${formatDate(state.approved.approvedAt)})`}.
          </p>
          {me.onboarding.questionnaireComplete ? null : (
            <BigButton iconEnd="arrow" onClick={onNext}>
              Next: your job wishes
            </BigButton>
          )}
        </div>
      ) : (
        <div className="jaa-stack jaa-stack--tight">
          <BigButton icon="check" disabled>
            Looks good
          </BigButton>
          <p className="jaa-hint jaa-rc-center">Add your details above first.</p>
        </div>
      )}
    </>
  );
}

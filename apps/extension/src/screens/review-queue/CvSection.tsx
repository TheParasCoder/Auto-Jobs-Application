import { useState, type ReactNode } from 'react';
import type { SelectedCv } from '@jaa/contracts';
import { Banner, Button, errorMessage, Select, Skeleton } from '../../components';
import { announce } from '../../state/announce';
import { useApiMutation, useApiQuery } from '../../state/api';
import { useShell } from '../../state/shell';
import { storeApplicationDetail } from './cache';
import { DownloadCvButton } from './DownloadCvButton';
import { STATUS_PRESENTATION } from './labels';

export interface CvSectionProps {
  applicationId: string;
  /** The CV version of the current draft; null when there is no draft or no CV. */
  cv: SelectedCv | null;
  hasDraft: boolean;
  /** Whether the application may be prepared (again) in its current status. */
  canPrepare: boolean;
  online: boolean;
}

/** Shows the CV version an application uses and lets the candidate pick another one (a new draft). */
export function CvSection({ applicationId, cv, hasDraft, canPrepare, online }: CvSectionProps): ReactNode {
  const { navigate } = useShell();
  const resumes = useApiQuery('resumeList');
  const prepare = useApiMutation('applicationPrepareDraft');
  const [choice, setChoice] = useState<string | null>(null);

  const usable = (resumes.data?.items ?? []).filter(
    (resume) => resume.status === 'parsed' || resume.status === 'needs_manual',
  );
  const fallback = cv?.resumeId ?? usable.find((resume) => resume.isActive)?.id ?? usable[0]?.id ?? '';
  const selected = choice !== null && usable.some((resume) => resume.id === choice) ? choice : fallback;
  const changed = cv !== null && selected !== '' && selected !== cv.resumeId;

  const run = (): void => {
    void prepare
      .run({ params: { applicationId }, body: selected === '' ? {} : { cvAssetId: selected } })
      .then((result) => {
        if (!result.ok) return;
        storeApplicationDetail(result.data);
        setChoice(null);
        announce(`Application prepared. Status: ${STATUS_PRESENTATION[result.data.status].label}.`);
      });
  };

  return (
    <div className="jaa-stack jaa-stack--tight">
      {cv === null ? (
        <p className="jaa-rq-reason">
          {hasDraft
            ? 'No CV is selected for this application.'
            : 'This application has not been prepared yet.'}
        </p>
      ) : (
        <>
          <p>
            Selected: <strong>Version {cv.versionNo}</strong> ·{' '}
            <span className="jaa-rq-break">{cv.filename}</span>
          </p>
          <div className="jaa-row">
            <DownloadCvButton resumeId={cv.resumeId} filename={cv.filename} disabled={!online} />
          </div>
        </>
      )}
      {!canPrepare ? (
        <p className="jaa-hint">The CV cannot be changed in the current status.</p>
      ) : resumes.isLoading ? (
        <Skeleton lines={2} label="Loading your CV versions" />
      ) : resumes.data === undefined ? (
        <Banner
          tone="danger"
          title="Your CV versions could not be loaded"
          action={
            <Button size="sm" onClick={resumes.refetch} disabled={!online}>
              Try again
            </Button>
          }
        >
          {errorMessage(resumes.error)}
        </Banner>
      ) : usable.length === 0 ? (
        <>
          <p className="jaa-hint">You have no CV that can be used yet.</p>
          <div className="jaa-row">
            <Button size="sm" onClick={() => navigate('review-cv')}>
              Go to Review CV
            </Button>
          </div>
        </>
      ) : (
        <>
          <Select
            label="CV version for this application"
            value={selected}
            onValueChange={setChoice}
            options={usable.map((resume) => ({
              value: resume.id,
              label: `Version ${resume.versionNo}: ${resume.filename}${resume.isActive ? ' (active CV)' : ''}`,
            }))}
            disabled={!online || prepare.isPending}
            hint="Changing the CV prepares the application again with that version."
          />
          <div className="jaa-row">
            <Button
              variant={hasDraft && !changed ? 'secondary' : 'primary'}
              busy={prepare.isPending}
              disabled={!online}
              onClick={run}
            >
              {!hasDraft
                ? 'Prepare application'
                : changed
                  ? 'Use this CV and prepare again'
                  : 'Prepare again'}
            </Button>
          </div>
        </>
      )}
      {prepare.error === undefined ? null : (
        <Banner tone="danger" title="The application could not be prepared">
          {errorMessage(prepare.error)}
        </Banner>
      )}
    </div>
  );
}

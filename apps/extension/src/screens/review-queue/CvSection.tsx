import { useId, useState, type ReactNode } from 'react';
import type { SelectedCv } from '@jaa/contracts';
import { Banner, BigButton, Button, errorMessage, Icon, Select, Skeleton } from '../../components';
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

/**
 * The CV an application uses, with "Change" to pick another version (which prepares the application
 * again). Without a draft, "Get it ready" is the main action of the screen.
 */
export function CvSection({ applicationId, cv, hasDraft, canPrepare, online }: CvSectionProps): ReactNode {
  const { navigate } = useShell();
  const pickerId = useId();
  const [picking, setPicking] = useState(false);
  const showPicker = canPrepare && (picking || !hasDraft || cv === null);
  const resumes = useApiQuery('resumeList', undefined, { enabled: canPrepare });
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
        setPicking(false);
        announce(`Application ready. Status: ${STATUS_PRESENTATION[result.data.status].label}.`);
      });
  };

  let picker: ReactNode = null;
  if (showPicker) {
    if (resumes.isLoading) picker = <Skeleton lines={2} label="Loading your CVs" />;
    else if (resumes.data === undefined) {
      picker = (
        <Banner
          tone="danger"
          title="We could not load your CVs"
          action={
            <Button size="sm" onClick={resumes.refetch} disabled={!online}>
              Try again
            </Button>
          }
        >
          {errorMessage(resumes.error)}
        </Banner>
      );
    } else if (usable.length === 0) {
      picker = (
        <>
          <p className="jaa-hint">You have no CV we can use yet.</p>
          <div className="jaa-row">
            <Button size="sm" icon="upload" onClick={() => navigate('review-cv')}>
              Upload a CV
            </Button>
          </div>
        </>
      );
    } else {
      const label = !hasDraft ? 'Get it ready' : changed ? 'Use this CV' : 'Get it ready again';
      picker = (
        <div className="jaa-stack jaa-stack--tight" id={pickerId}>
          <Select
            label="CV for this job"
            value={selected}
            onValueChange={setChoice}
            options={usable.map((resume) => ({
              value: resume.id,
              label: `${resume.filename} (version ${resume.versionNo}${resume.isActive ? ', main CV' : ''})`,
            }))}
            disabled={!online || prepare.isPending}
          />
          {hasDraft ? (
            <div className="jaa-row">
              <Button
                variant={changed ? 'primary' : 'secondary'}
                busy={prepare.isPending}
                disabled={!online}
                onClick={run}
              >
                {label}
              </Button>
              <Button variant="ghost" disabled={prepare.isPending} onClick={() => setPicking(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <BigButton icon="sparkle" busy={prepare.isPending} disabled={!online} onClick={run}>
              {label}
            </BigButton>
          )}
        </div>
      );
    }
  }

  return (
    <div className="jaa-stack jaa-stack--tight">
      {cv === null ? (
        <p>{hasDraft ? 'No CV is chosen for this job yet.' : 'We have not prepared this application yet.'}</p>
      ) : (
        <div className="jaa-rq-file">
          <span className="jaa-rq-file__icon">
            <Icon name="file" size={20} />
          </span>
          <span className="jaa-rq-file__name">
            <strong className="jaa-rq-break">{cv.filename}</strong>
            <span className="jaa-muted">Version {cv.versionNo}</span>
          </span>
        </div>
      )}
      {cv === null ? null : (
        <div className="jaa-row">
          <DownloadCvButton resumeId={cv.resumeId} filename={cv.filename} disabled={!online} />
          {canPrepare && hasDraft ? (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={picking}
              aria-controls={picking ? pickerId : undefined}
              onClick={() => setPicking(!picking)}
            >
              Change <span className="jaa-visually-hidden">the CV</span>
            </Button>
          ) : null}
        </div>
      )}
      {picker}
      {prepare.error === undefined ? null : (
        <Banner tone="danger" title="We could not get it ready">
          {errorMessage(prepare.error)}
        </Banner>
      )}
    </div>
  );
}

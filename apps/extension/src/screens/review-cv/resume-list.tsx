import { useState, type ReactNode } from 'react';
import type { Resume } from '@jaa/contracts';
import { Badge, Button, errorMessage, Icon } from '../../components';
import { api } from '../../lib/api-client';
import { formatBytes, formatDate } from '../../lib/format';
import { announce } from '../../state/announce';
import { useApiMutation } from '../../state/api';
import { safeFilename, saveBlob } from '../account/save-file';
import { AFTER_RESUME_CHANGE } from './progress';
import { isProcessing, resumeMessage, STATUS_LABELS } from './resume-messages';
import './review-cv.css';

export interface ResumeListProps {
  resumes: readonly Resume[];
  /** Offline: everything that writes is switched off. */
  disabled: boolean;
  /** "Fill in by hand": continue to the details without a readable CV. */
  onFinishManually: () => void;
  /** "Upload a different file": move the focus to the file picker. */
  onReplace: () => void;
  /** The active CV changed (the shell's onboarding state needs a reload). */
  onActiveChanged: () => void;
}

/** Every uploaded CV version with its status, what to do next, the explicit active choice and download. */
export function ResumeList({ resumes, ...rowProps }: ResumeListProps): ReactNode {
  return (
    <ul className="jaa-rc-list" aria-label="Your CV versions">
      {[...resumes]
        .sort((a, b) => b.versionNo - a.versionNo)
        .map((resume) => (
          <ResumeRow key={resume.id} resume={resume} {...rowProps} />
        ))}
    </ul>
  );
}

function ResumeRow({
  resume,
  disabled,
  onFinishManually,
  onReplace,
  onActiveChanged,
}: Omit<ResumeListProps, 'resumes'> & { resume: Resume }): ReactNode {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<unknown>(undefined);
  const select = useApiMutation('resumeSelect', {
    invalidate: AFTER_RESUME_CHANGE,
    onSuccess: () => {
      announce(`We will send ${resume.filename} with your applications`);
      onActiveChanged();
    },
  });
  const reparse = useApiMutation('resumeReparse', {
    invalidate: AFTER_RESUME_CHANGE,
    onSuccess: () => announce(`Reading ${resume.filename} again`),
  });
  const remove = useApiMutation('resumeDelete', {
    invalidate: AFTER_RESUME_CHANGE,
    onSuccess: () => {
      announce(`${resume.filename} was deleted`);
      onActiveChanged();
    },
  });

  const params = { resumeId: resume.id };
  const status = STATUS_LABELS[resume.status];
  const processing = isProcessing(resume.status);
  const selectable = resume.status === 'parsed' || resume.status === 'needs_manual';
  const busy = select.isPending || reparse.isPending || remove.isPending || downloading;
  const failure = select.error ?? reparse.error ?? remove.error ?? downloadError;
  const message = resumeMessage(resume);
  const version = `version ${resume.versionNo}`;

  const download = async (): Promise<void> => {
    setDownloading(true);
    setDownloadError(undefined);
    try {
      // Through the authorised route: the file is fetched with the session, never by a public link.
      const file = await api.download('resumeDownload', { params });
      saveBlob(file.blob, safeFilename(file.filename ?? resume.filename, `cv.${resume.type}`));
      announce(`${resume.filename} downloaded`);
    } catch (error) {
      setDownloadError(error);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <li className="jaa-rc-cv" aria-busy={processing || undefined}>
      <div className="jaa-rc-cv__head">
        <span className="jaa-rc-cv__icon">
          <Icon name="file" size={20} />
        </span>
        <div className="jaa-rc-cv__text">
          <strong className="jaa-rc-wrap">{resume.filename}</strong>
          <span className="jaa-hint">
            {resume.type.toUpperCase()} · {formatBytes(resume.sizeBytes)}
            {resume.pageCount === null
              ? ''
              : ` · ${resume.pageCount} ${resume.pageCount === 1 ? 'page' : 'pages'}`}
            {` · ${formatDate(resume.createdAt)}`}
          </span>
        </div>
      </div>
      <div className="jaa-row">
        {resume.isActive ? <Badge tone="success">We send this one</Badge> : null}
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      {message === '' ? null : <p>{message}</p>}
      {failure === undefined ? null : (
        <p className="jaa-field-error" role="alert">
          <span aria-hidden="true">! </span>
          {errorMessage(failure)}
        </p>
      )}
      <div className="jaa-row">
        {selectable && !resume.isActive ? (
          <Button
            size="sm"
            variant="primary"
            busy={select.isPending}
            disabled={disabled || busy}
            onClick={() => void select.run({ params })}
          >
            Use this CV <span className="jaa-visually-hidden">({version})</span>
          </Button>
        ) : null}
        {resume.actionable.canFinishManually ? (
          <Button size="sm" disabled={disabled} onClick={onFinishManually}>
            Fill in by hand
          </Button>
        ) : null}
        {resume.actionable.canReplace ? (
          <Button size="sm" disabled={disabled} onClick={onReplace}>
            Upload a different file
          </Button>
        ) : null}
        {resume.status === 'failed' ? (
          <Button
            size="sm"
            busy={reparse.isPending}
            disabled={disabled || busy}
            onClick={() => void reparse.run({ params })}
          >
            Try reading again <span className="jaa-visually-hidden">({version})</span>
          </Button>
        ) : null}
        {processing || resume.status === 'rejected' ? null : (
          <Button
            size="sm"
            variant="ghost"
            busy={downloading}
            disabled={disabled || busy}
            onClick={() => void download()}
          >
            Download <span className="jaa-visually-hidden">{version}</span>
          </Button>
        )}
        {processing || confirmingDelete ? null : (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || busy}
            onClick={() => setConfirmingDelete(true)}
          >
            Delete <span className="jaa-visually-hidden">{version}</span>
          </Button>
        )}
      </div>
      {confirmingDelete ? (
        <div className="jaa-rc-confirm" role="group" aria-label={`Delete ${version}?`}>
          <p>Delete this file? Your saved details stay.</p>
          <div className="jaa-row">
            <Button
              size="sm"
              variant="danger"
              busy={remove.isPending}
              disabled={disabled || busy}
              onClick={() => void remove.run({ params }).then(() => setConfirmingDelete(false))}
            >
              Yes, delete <span className="jaa-visually-hidden">{version}</span>
            </Button>
            <Button size="sm" onClick={() => setConfirmingDelete(false)} disabled={remove.isPending}>
              Keep it
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

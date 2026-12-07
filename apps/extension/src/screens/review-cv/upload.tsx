// Step 1 of setup: one big drop zone for the CV, a friendly "Reading your CV..." while it is read,
// a clear message with a retry when it cannot be read, and the hand-filled path.
import { useState, type DragEvent, type ReactNode } from 'react';
import type { Resume } from '@jaa/contracts';
import {
  BigButton,
  Button,
  Card,
  Disclosure,
  ErrorState,
  errorMessage,
  Icon,
  Skeleton,
} from '../../components';
import { api } from '../../lib/api-client';
import { formatBytes } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation } from '../../state/api';
import { invalidateQueries } from '../../state/query';
import { useShell } from '../../state/shell';
import { AFTER_RESUME_CHANGE, latestResume, useResumeList } from './progress';
import { ResumeList } from './resume-list';
import {
  ACCEPT_ATTRIBUTE,
  checkFileBeforeUpload,
  isProcessing,
  MAX_CV_BYTES,
  resumeMessage,
  UPLOAD_FIELD,
} from './resume-messages';
import './review-cv.css';

/** Id of the file input, so other parts of the panel can move the focus to it. */
export const FILE_INPUT_ID = 'jaa-rc-file-input';

interface Attempt {
  name: string;
  state: 'uploading' | 'uploaded' | 'refused' | 'failed';
  message: string;
  /** The new file, once the server accepted it. */
  resumeId?: string;
}

export interface UploadStepProps {
  /** "No CV? Fill in by hand": continue to the details without a readable file. */
  onManual: () => void;
  /** "Next: check your details". */
  onContinue: () => void;
}

export function UploadStep({ onManual, onContinue }: UploadStepProps): ReactNode {
  const { online, refreshMe } = useShell();
  const resumes = useResumeList();
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [another, setAnother] = useState(false);
  const items = resumes.data?.items;
  const latest = latestResume(items);

  const upload = async (files: readonly File[]): Promise<void> => {
    const file = files[0];
    if (!online || file === undefined) return;
    const refusal = checkFileBeforeUpload(file);
    if (refusal !== null) {
      setAttempt({ name: file.name, state: 'refused', message: refusal });
      announce(`${file.name} was not uploaded. ${refusal}`);
      return;
    }
    setAttempt({ name: file.name, state: 'uploading', message: '' });
    const form = new FormData();
    form.append(UPLOAD_FIELD, file, file.name);
    try {
      const created = await api.upload('resumeUpload', form);
      setAttempt({ name: file.name, state: 'uploaded', message: '', resumeId: created.id });
      setAnother(false);
      announce(`${file.name} uploaded. Reading your CV…`);
      invalidateQueries(queryKey('resumeList'));
      refreshMe();
    } catch (error) {
      // The server's own words say what was wrong with the file (too large, not a PDF or DOCX, ...).
      setAttempt({ name: file.name, state: 'failed', message: errorMessage(error) });
      announce(`${file.name} was not uploaded.`);
    }
  };

  if (items === undefined) {
    return resumes.status === 'error' ? (
      <ErrorState
        error={resumes.error}
        title="Your CV files could not be loaded"
        onRetry={resumes.refetch}
        retryDisabled={!online}
      />
    ) : (
      <Skeleton lines={3} label="Loading your CV files" />
    );
  }

  const uploadFailed = attempt?.state === 'refused' || attempt?.state === 'failed';
  // Until the list shows the new file, the upload is still "being read".
  const waitingForList =
    attempt?.state === 'uploaded' && !items.some((resume) => resume.id === attempt.resumeId);
  const reading =
    attempt?.state === 'uploading' || waitingForList || (latest !== null && isProcessing(latest.status));
  const readable = items.filter((resume) => resume.status === 'parsed');
  const chosen = items.find((resume) => resume.isActive) ?? null;
  const problem = !uploadFailed && !reading && latest !== null && isUnusable(latest) ? latest : null;
  const done = !uploadFailed && !reading && problem === null && chosen !== null;
  const mustPick = !uploadFailed && !reading && chosen === null && readable.length > 1;
  const showDrop = !reading && (!done || another) && !mustPick;
  // A new file was read but another one is still the CV we send: say so, and offer the switch.
  const fresh =
    attempt?.state === 'uploaded' ? items.find((resume) => resume.id === attempt.resumeId) : undefined;
  const newer =
    done && !another && fresh?.status === 'parsed' && chosen !== null && fresh.id !== chosen.id
      ? fresh
      : null;

  return (
    <div className="jaa-stack">
      {reading ? <Reading status={attempt?.state === 'uploading' ? 'uploading' : latest?.status} /> : null}

      {uploadFailed ? (
        <Card tone="danger" icon="alert" title="We could not use this file" level={3}>
          <p className="jaa-rc-wrap">
            <strong>{attempt.name}</strong>
          </p>
          <p role="alert">{attempt.message}</p>
        </Card>
      ) : null}

      {problem === null ? null : <ProblemCard resume={problem} onManual={onManual} />}

      {newer !== null && chosen !== null ? (
        <NewCvCard resume={newer} current={chosen} onChanged={refreshMe} />
      ) : null}

      {done && !another && newer === null ? (
        <Card tone="success" icon="check-circle" title="Got your CV!" level={3}>
          <p>
            We read <strong className="jaa-rc-wrap">{chosen.filename}</strong>. We will send this CV with your
            applications. <span aria-hidden="true">🎉</span>
          </p>
        </Card>
      ) : null}

      {mustPick ? (
        <Card tone="warning" icon="file" title="Which CV should we send?" level={3}>
          <p>You have more than one CV. Pick the one to send.</p>
          <ResumeList
            resumes={readable}
            disabled={!online}
            onFinishManually={onManual}
            onReplace={() => setAnother(true)}
            onActiveChanged={refreshMe}
          />
        </Card>
      ) : null}

      {showDrop ? (
        <DropZone
          disabled={!online}
          busy={attempt?.state === 'uploading'}
          onFiles={(files) => void upload(files)}
        />
      ) : null}
      {online ? null : <p className="jaa-hint">You are offline. Uploading works again when you reconnect.</p>}

      {done && !another ? (
        <>
          <BigButton iconEnd="arrow" onClick={onContinue}>
            Next: check your details
          </BigButton>
          <div className="jaa-rc-center">
            <Button variant="ghost" size="sm" icon="upload" onClick={() => setAnother(true)}>
              Upload a different CV
            </Button>
          </div>
        </>
      ) : null}

      {done || reading ? null : (
        <div className="jaa-rc-center">
          <Button variant="ghost" size="sm" onClick={onManual} disabled={!online}>
            No CV? Fill in by hand
          </Button>
        </div>
      )}

      {items.length === 0 ? null : (
        <Disclosure summary="Your CV files" hint="Download, delete or pick another CV">
          <ResumeList
            resumes={items}
            disabled={!online}
            onFinishManually={onManual}
            onReplace={() => {
              setAnother(true);
              setTimeout(() => document.getElementById(FILE_INPUT_ID)?.focus(), 0);
            }}
            onActiveChanged={refreshMe}
          />
        </Disclosure>
      )}
    </div>
  );
}

function NewCvCard({
  resume,
  current,
  onChanged,
}: {
  resume: Resume;
  current: Resume;
  onChanged: () => void;
}): ReactNode {
  const { online } = useShell();
  const select = useApiMutation('resumeSelect', {
    invalidate: AFTER_RESUME_CHANGE,
    onSuccess: () => {
      announce(`We will send ${resume.filename} with your applications`);
      onChanged();
    },
  });
  return (
    <Card tone="success" icon="check-circle" title="Your new CV is ready" level={3}>
      <p>
        We read <strong className="jaa-rc-wrap">{resume.filename}</strong>. We still send{' '}
        <strong className="jaa-rc-wrap">{current.filename}</strong> with your applications.
      </p>
      {select.error === undefined ? null : (
        <p className="jaa-field-error" role="alert">
          <span aria-hidden="true">! </span>
          {errorMessage(select.error)}
        </p>
      )}
      <Button
        variant="primary"
        icon="check"
        busy={select.isPending}
        disabled={!online}
        onClick={() => void select.run({ params: { resumeId: resume.id } })}
      >
        Send the new CV instead
      </Button>
    </Card>
  );
}

const isUnusable = (resume: Resume): boolean =>
  resume.status === 'needs_manual' || resume.status === 'rejected' || resume.status === 'failed';

function DropZone({
  disabled,
  busy,
  onFiles,
}: {
  disabled: boolean;
  busy: boolean;
  onFiles: (files: File[]) => void;
}): ReactNode {
  const [dragging, setDragging] = useState(false);
  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragging(false);
    if (!disabled) onFiles([...event.dataTransfer.files]);
  };
  return (
    <div
      className={`jaa-rc-drop${dragging ? ' jaa-rc-drop--active' : ''}${disabled ? ' jaa-rc-drop--off' : ''}`}
      data-testid="cv-drop-zone"
      onDragEnter={(event) => {
        event.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      {/* The real file input stays in the Tab order; the big label is what pointer users press. */}
      <input
        id={FILE_INPUT_ID}
        className="jaa-rc-file"
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        disabled={disabled}
        aria-busy={busy || undefined}
        aria-describedby={`${FILE_INPUT_ID}-hint`}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // Cleared so that choosing the same file again is a change.
          event.target.value = '';
          onFiles(files);
        }}
      />
      <label className="jaa-rc-drop__label" htmlFor={FILE_INPUT_ID}>
        <span className="jaa-rc-drop__icon">
          <Icon name="upload" size={30} />
        </span>
        <span className="jaa-rc-drop__title">{dragging ? 'Drop it here' : 'Choose your CV'}</span>
        <span className="jaa-rc-drop__text">or drag the file into this box</span>
      </label>
      <p className="jaa-rc-drop__hint" id={`${FILE_INPUT_ID}-hint`}>
        PDF or Word (DOCX), up to {formatBytes(MAX_CV_BYTES)}
      </p>
    </div>
  );
}

const READING_STEPS = [
  { id: 'upload', label: 'Uploading' },
  { id: 'check', label: 'Safety check' },
  { id: 'read', label: 'Reading your details' },
] as const;

function Reading({ status }: { status: Resume['status'] | 'uploading' | undefined }): ReactNode {
  const index = status === 'uploading' ? 0 : status === 'parsing' ? 2 : 1;
  return (
    <div className="jaa-card jaa-card--primary jaa-rc-reading" role="status" aria-live="polite">
      <span className="jaa-rc-reading__spinner" aria-hidden="true" />
      <h3 className="jaa-rc-reading__title">Reading your CV…</h3>
      <p className="jaa-hint">This takes a few seconds. You can wait here.</p>
      <ol className="jaa-rc-reading__steps">
        {READING_STEPS.map((step, position) => {
          const state = position < index ? 'done' : position === index ? 'now' : 'later';
          return (
            <li key={step.id} className={`jaa-rc-reading__step jaa-rc-reading__step--${state}`}>
              <span className="jaa-rc-reading__dot" aria-hidden="true">
                {state === 'done' ? <Icon name="check" size={14} /> : null}
              </span>
              {step.label}
              <span className="jaa-visually-hidden">
                {state === 'done' ? ' (done)' : state === 'now' ? ' (now)' : ''}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function ProblemCard({ resume, onManual }: { resume: Resume; onManual: () => void }): ReactNode {
  const { online } = useShell();
  const reparse = useApiMutation('resumeReparse', {
    invalidate: AFTER_RESUME_CHANGE,
    onSuccess: () => announce(`Reading ${resume.filename} again`),
  });
  return (
    <Card tone="danger" icon="alert" title="We could not read this CV" level={3}>
      <p className="jaa-rc-wrap">
        <strong>{resume.filename}</strong>
      </p>
      <p>{resumeMessage(resume)}</p>
      {reparse.error === undefined ? null : (
        <p className="jaa-field-error" role="alert">
          <span aria-hidden="true">! </span>
          {errorMessage(reparse.error)}
        </p>
      )}
      <div className="jaa-row">
        {resume.status === 'failed' ? (
          <Button
            variant="secondary"
            size="sm"
            icon="arrow"
            busy={reparse.isPending}
            disabled={!online}
            onClick={() => void reparse.run({ params: { resumeId: resume.id } })}
          >
            Try reading again
          </Button>
        ) : null}
        {resume.actionable.canFinishManually ? (
          <Button variant="secondary" size="sm" disabled={!online} onClick={onManual}>
            Fill in by hand
          </Button>
        ) : null}
      </div>
      <p className="jaa-hint">Or choose another file below.</p>
    </Card>
  );
}

import { useState, type DragEvent, type ReactNode } from 'react';
import type { Resume } from '@jaa/contracts';
import { Badge, errorMessage } from '../../components';
import { api } from '../../lib/api-client';
import { formatBytes } from '../../lib/format';
import { announce } from '../../state/announce';
import { ACCEPT_ATTRIBUTE, checkFileBeforeUpload, MAX_CV_BYTES, UPLOAD_FIELD } from './resume-messages';
import './review-cv.css';

interface Attempt {
  id: number;
  name: string;
  size: number;
  state: 'uploading' | 'uploaded' | 'refused' | 'failed';
  message: string;
}

const ATTEMPT_BADGE = {
  uploading: { tone: 'info', label: 'Uploading' },
  uploaded: { tone: 'success', label: 'Uploaded' },
  refused: { tone: 'danger', label: 'Not uploaded' },
  failed: { tone: 'danger', label: 'Upload failed' },
} as const;

let nextAttemptId = 1;

export interface UploadCardProps {
  /** Id of the file input, so other parts of the screen can move the focus to it. */
  inputId: string;
  /** Offline: uploading is switched off. */
  disabled: boolean;
  onUploaded: (resume: Resume) => void;
}

/**
 * CV upload by file picker or drag and drop. The file picker is a real, visible file input, so it
 * works with the keyboard; the drop area is an addition for pointer users. Each file is checked
 * (type, size) before anything is sent, and every outcome is listed with what to do next.
 */
export function UploadCard({ inputId, disabled, onUploaded }: UploadCardProps): ReactNode {
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [dragging, setDragging] = useState(false);
  const busy = attempts.some((attempt) => attempt.state === 'uploading');

  const update = (id: number, patch: Partial<Attempt>): void =>
    setAttempts((current) =>
      current.map((attempt) => (attempt.id === id ? { ...attempt, ...patch } : attempt)),
    );

  const uploadAll = async (files: readonly File[]): Promise<void> => {
    if (disabled || files.length === 0) return;
    const batch = files.map((file) => {
      const refusal = checkFileBeforeUpload(file);
      const attempt: Attempt = {
        id: nextAttemptId++,
        name: file.name,
        size: file.size,
        state: refusal === null ? 'uploading' : 'refused',
        message: refusal ?? 'Uploading…',
      };
      return { file, attempt };
    });
    setAttempts((current) => [...batch.map((entry) => entry.attempt), ...current].slice(0, 8));
    const refused = batch.filter((entry) => entry.attempt.state === 'refused');
    if (refused.length > 0)
      announce(
        `${refused.length === 1 ? 'A file was' : 'Some files were'} not uploaded. See the upload list.`,
      );

    for (const { file, attempt } of batch) {
      if (attempt.state !== 'uploading') continue;
      const form = new FormData();
      form.append(UPLOAD_FIELD, file, file.name);
      try {
        const resume = await api.upload('resumeUpload', form);
        update(attempt.id, {
          state: 'uploaded',
          message: 'Uploaded. It is now being checked and read; see “Your CV versions” below.',
        });
        announce(`${file.name} uploaded. It is being checked.`);
        onUploaded(resume);
      } catch (error) {
        // The server's own message says what was wrong with the file (too large, not a PDF or DOCX, ...).
        update(attempt.id, { state: 'failed', message: errorMessage(error) });
        announce(`${file.name} was not uploaded.`);
      }
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragging(false);
    void uploadAll([...event.dataTransfer.files]);
  };

  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-rc-upload">
      <h3 id="jaa-rc-upload">Upload your CV</h3>
      <div
        className={`jaa-rc-drop${dragging ? ' jaa-rc-drop--active' : ''}`}
        onDragEnter={(event) => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <label className="jaa-label" htmlFor={inputId}>
          Choose a PDF or DOCX file
        </label>
        <p className="jaa-hint" id={`${inputId}-hint`}>
          PDF or DOCX, up to {formatBytes(MAX_CV_BYTES)}. Text-based files work best; scans and
          password-protected files cannot be read. You can also drag a file onto this box.
        </p>
        <input
          id={inputId}
          className="jaa-rc-file"
          type="file"
          accept={ACCEPT_ATTRIBUTE}
          disabled={disabled}
          aria-busy={busy || undefined}
          aria-describedby={`${inputId}-hint`}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            // Cleared so that choosing the same file again is a change.
            event.target.value = '';
            void uploadAll(files);
          }}
        />
        {dragging ? (
          <p className="jaa-rc-drop__cue" aria-hidden="true">
            Drop the file to upload it
          </p>
        ) : null}
      </div>
      {disabled ? (
        <p className="jaa-hint">You are offline. Uploading works again when you reconnect.</p>
      ) : null}
      <p className="jaa-hint">Uploading does not change which CV is used: you choose that below.</p>
      {attempts.length === 0 ? null : (
        <ul className="jaa-rc-list" aria-label="Uploads from this visit">
          {attempts.map((attempt) => (
            <li key={attempt.id} className="jaa-rc-item">
              <div className="jaa-rc-item__head">
                <strong className="jaa-rc-wrap">{attempt.name}</strong>
                <Badge tone={ATTEMPT_BADGE[attempt.state].tone}>{ATTEMPT_BADGE[attempt.state].label}</Badge>
              </div>
              <p className="jaa-hint">{formatBytes(attempt.size)}</p>
              <p role={attempt.state === 'refused' || attempt.state === 'failed' ? 'alert' : undefined}>
                {attempt.message}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

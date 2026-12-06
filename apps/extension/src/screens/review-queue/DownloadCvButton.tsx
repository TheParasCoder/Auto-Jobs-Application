import { useState, type ReactNode } from 'react';
import { Button, errorMessage } from '../../components';
import { api } from '../../lib/api-client';
import { announce } from '../../state/announce';
import { saveBlob } from './save-blob';

/** Downloads the original CV file through the API (the bytes the candidate uploaded, unchanged). */
export function DownloadCvButton({
  resumeId,
  filename,
  disabled = false,
}: {
  resumeId: string;
  filename: string;
  disabled?: boolean;
}): ReactNode {
  const [state, setState] = useState<{ busy: boolean; error: unknown }>({ busy: false, error: undefined });

  const download = (): void => {
    setState({ busy: true, error: undefined });
    api.download('resumeDownload', { params: { resumeId } }).then(
      (file) => {
        saveBlob(file.blob, file.filename ?? filename);
        setState({ busy: false, error: undefined });
        announce(`Downloaded ${filename}`);
      },
      (error: unknown) => setState({ busy: false, error }),
    );
  };

  return (
    <>
      <Button size="sm" busy={state.busy} disabled={disabled} onClick={download}>
        Download CV
        <span className="jaa-visually-hidden"> ({filename})</span>
      </Button>
      {state.error === undefined ? null : (
        <p className="jaa-field-error" role="alert">
          <span aria-hidden="true">! </span>
          {errorMessage(state.error)}
        </p>
      )}
    </>
  );
}

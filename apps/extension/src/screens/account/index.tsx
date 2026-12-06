import { useState, type ReactNode } from 'react';
import { ACCOUNT_DELETE_CONFIRMATION } from '@jaa/contracts/enums';
import { Banner, Button, Dialog, errorMessage, Field } from '../../components';
import { api } from '../../lib/api-client';
import { signOut, signOutEverywhere } from '../../lib/auth';
import { API_ORIGIN, TARGET, VERSION } from '../../lib/config';
import { clearSession } from '../../lib/session-store';
import { announce } from '../../state/announce';
import { useShell } from '../../state/shell';
import { safeFilename, saveBlob } from './save-file';

const EXPORT_FALLBACK_NAME = 'job-application-assistant-export.json';

type Busy = 'sign-out' | 'sign-out-everywhere' | 'export' | 'delete' | null;

interface Problem {
  /** What was being attempted, as the title of the message. */
  title: string;
  error: unknown;
}

/**
 * Account screen: who is signed in, sign out (here or everywhere), export of everything the user
 * owns, account deletion behind a typed confirmation, and the build information.
 * The app shell (src/sidepanel/App.tsx) imports `AccountScreen` from this path.
 */
export function AccountScreen(): ReactNode {
  const { me, online } = useShell();
  const [busy, setBusy] = useState<Busy>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [exported, setExported] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [deleteError, setDeleteError] = useState<unknown>(null);

  const offlineHint = online ? undefined : 'You are offline. This needs a connection.';

  const leaveEverywhere = async (): Promise<void> => {
    setBusy('sign-out-everywhere');
    setProblem(null);
    try {
      // Throws when the server could not be told: "everywhere" is never claimed without it.
      await signOutEverywhere();
    } catch (error) {
      setProblem({ title: 'You are still signed in on your other devices', error });
      setBusy(null);
    }
  };

  const exportData = async (): Promise<void> => {
    setBusy('export');
    setProblem(null);
    setExported(false);
    try {
      const file = await api.download('accountExport');
      saveBlob(file.blob, safeFilename(file.filename, EXPORT_FALLBACK_NAME));
      setExported(true);
      announce('Your data export was downloaded');
    } catch (error) {
      setProblem({ title: 'Your data could not be exported', error });
    } finally {
      setBusy(null);
    }
  };

  const closeDelete = (): void => {
    if (busy === 'delete') return;
    setDeleteOpen(false);
    setTyped('');
    setDeleteError(null);
  };

  const deleteAccount = async (): Promise<void> => {
    if (typed !== ACCOUNT_DELETE_CONFIRMATION) return;
    setBusy('delete');
    setDeleteError(null);
    try {
      await api.call('accountDelete', { body: { confirm: ACCOUNT_DELETE_CONFIRMATION } });
      announce('Your account was deleted');
      // The session no longer exists on the server; forget it here so the panel returns to Sign In.
      await clearSession('signed_out');
    } catch (error) {
      setDeleteError(error);
      setBusy(null);
    }
  };

  const phraseMatches = typed === ACCOUNT_DELETE_CONFIRMATION;

  return (
    <div className="jaa-stack">
      <h2>Account</h2>

      {problem === null ? null : (
        <Banner tone="danger" title={problem.title} onDismiss={() => setProblem(null)}>
          {errorMessage(problem.error)}
        </Banner>
      )}

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-account-session">
        <h3 id="jaa-account-session">Signed in</h3>
        <p>
          Signed in as <strong>{me.user.email}</strong>
        </p>
        <div className="jaa-row">
          <Button
            busy={busy === 'sign-out'}
            disabled={busy !== null}
            onClick={() => {
              setBusy('sign-out');
              // Works offline too: the session is always forgotten on this device.
              void signOut().finally(() => setBusy(null));
            }}
          >
            Sign out
          </Button>
          <Button
            busy={busy === 'sign-out-everywhere'}
            disabled={!online || busy !== null}
            title={offlineHint}
            onClick={() => void leaveEverywhere()}
          >
            Sign out everywhere
          </Button>
        </div>
        <p className="jaa-hint">
          Sign out everywhere ends every session of this account, on this browser and on any other.
        </p>
      </section>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-account-data">
        <h3 id="jaa-account-data">Your data</h3>
        <p>
          Download one JSON file with everything stored for your account: profile, preferences, answers, CV
          records, searches and applications.
        </p>
        <div>
          <Button
            busy={busy === 'export'}
            disabled={!online || busy !== null}
            title={offlineHint}
            onClick={() => void exportData()}
          >
            Export my data
          </Button>
        </div>
        {exported ? (
          <p className="jaa-hint" role="status">
            Export downloaded. Check your browser&apos;s downloads.
          </p>
        ) : null}
      </section>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-account-delete">
        <h3 id="jaa-account-delete">Delete account</h3>
        <p>
          Deleting your account removes your profile, CV files, answers and application history for good. This
          cannot be undone. Export your data first if you want to keep a copy.
        </p>
        <div>
          <Button
            variant="danger"
            disabled={!online || busy !== null}
            title={offlineHint}
            onClick={() => setDeleteOpen(true)}
          >
            Delete my account
          </Button>
        </div>
        {online ? null : <p className="jaa-hint">You are offline. Connect to export or delete.</p>}
      </section>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-account-build">
        <h3 id="jaa-account-build">About this build</h3>
        <dl className="jaa-build-info">
          <div>
            <dt>Version</dt>
            <dd>{VERSION}</dd>
          </div>
          <div>
            <dt>Build target</dt>
            <dd>{TARGET}</dd>
          </div>
          <div>
            <dt>Server</dt>
            <dd>
              {API_ORIGIN} ({me.env})
            </dd>
          </div>
        </dl>
      </section>

      <Dialog
        open={deleteOpen}
        title="Delete your account?"
        description="Everything stored for your account will be removed for good."
        onClose={closeDelete}
        footer={
          <>
            <Button onClick={closeDelete} disabled={busy === 'delete'}>
              Keep my account
            </Button>
            <Button
              variant="danger"
              busy={busy === 'delete'}
              disabled={!phraseMatches || !online}
              onClick={() => void deleteAccount()}
            >
              Delete account for good
            </Button>
          </>
        }
      >
        <div className="jaa-stack jaa-stack--tight">
          <Field
            label={`Type ${ACCOUNT_DELETE_CONFIRMATION} to confirm`}
            value={typed}
            onValueChange={setTyped}
            autoComplete="off"
            hint="Capital letters, exactly as shown."
            required
          />
          {deleteError === null ? null : (
            <p className="jaa-field-error" role="alert">
              <span aria-hidden="true">! </span>
              {errorMessage(deleteError)}
            </p>
          )}
        </div>
      </Dialog>
    </div>
  );
}

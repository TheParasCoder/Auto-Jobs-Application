// My account: a simple list. Email, sign out, sign out everywhere, download my data, delete the
// account (with a typed confirmation), and the app details tucked away under "About this app".
import { useId, useState, type ReactNode } from 'react';
import { ACCOUNT_DELETE_CONFIRMATION } from '@jaa/contracts/enums';
import {
  Banner,
  Button,
  Dialog,
  Disclosure,
  errorMessage,
  Field,
  Icon,
  ScreenTitle,
  type IconName,
} from '../../components';
import { api } from '../../lib/api-client';
import { signOut, signOutEverywhere } from '../../lib/auth';
import { API_ORIGIN, TARGET, VERSION } from '../../lib/config';
import { clearSession } from '../../lib/session-store';
import { announce } from '../../state/announce';
import { useShell } from '../../state/shell';
import { safeFilename, saveBlob } from './save-file';
import './account.css';

const EXPORT_FALLBACK_NAME = 'job-application-assistant-export.json';

type Busy = 'sign-out' | 'sign-out-everywhere' | 'export' | 'delete' | null;

interface Problem {
  /** What was being attempted, as the title of the message. */
  title: string;
  error: unknown;
}

function Row({
  icon,
  label,
  hint,
  tone = 'default',
  busy,
  disabled,
  onClick,
}: {
  icon: IconName;
  label: string;
  hint: string;
  tone?: 'default' | 'danger';
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}): ReactNode {
  const id = useId();
  return (
    <li>
      <button
        type="button"
        className={`jaa-ac-row jaa-ac-row--${tone}`}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        aria-busy={busy || undefined}
        disabled={disabled || busy}
        onClick={onClick}
      >
        <span className="jaa-ac-row__icon">
          {busy ? <span className="jaa-spinner" aria-hidden="true" /> : <Icon name={icon} size={20} />}
        </span>
        <span className="jaa-ac-row__text">
          <span id={`${id}-label`} className="jaa-ac-row__label">
            {label}
          </span>
          <span id={`${id}-hint`} className="jaa-ac-row__hint">
            {hint}
          </span>
        </span>
        <Icon name="chevron" size={18} className="jaa-ac-row__go" />
      </button>
    </li>
  );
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
      announce('Your data was downloaded');
    } catch (error) {
      setProblem({ title: 'Your data could not be downloaded', error });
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
  const offline = !online;

  return (
    <div className="jaa-stack">
      <ScreenTitle icon="user" title="My account" subtitle={me.user.email} />

      {problem === null ? null : (
        <Banner tone="danger" title={problem.title} onDismiss={() => setProblem(null)}>
          {errorMessage(problem.error)}
        </Banner>
      )}
      {exported ? (
        <Banner tone="success" title="Downloaded">
          Look in your browser&apos;s downloads.
        </Banner>
      ) : null}

      <ul className="jaa-ac-list" aria-label="Account actions">
        <Row
          icon="logout"
          label="Sign out"
          hint="On this browser"
          busy={busy === 'sign-out'}
          disabled={busy !== null}
          onClick={() => {
            setBusy('sign-out');
            // Works offline too: the session is always forgotten on this device.
            void signOut().finally(() => setBusy(null));
          }}
        />
        <Row
          icon="shield"
          label="Sign out everywhere"
          hint="On all your devices"
          busy={busy === 'sign-out-everywhere'}
          disabled={offline || busy !== null}
          onClick={() => void leaveEverywhere()}
        />
        <Row
          icon="file"
          label="Download my data"
          hint="One file with everything we keep"
          busy={busy === 'export'}
          disabled={offline || busy !== null}
          onClick={() => void exportData()}
        />
        <Row
          icon="alert"
          label="Delete my account"
          hint="Removes everything for good"
          tone="danger"
          busy={false}
          disabled={offline || busy !== null}
          onClick={() => setDeleteOpen(true)}
        />
      </ul>
      {offline ? <p className="jaa-hint">You are offline. Only Sign out works now.</p> : null}

      <Disclosure summary="About this app" hint="Version and server">
        <section aria-labelledby="jaa-account-build">
          <h3 id="jaa-account-build" className="jaa-visually-hidden">
            About this app
          </h3>
          <dl className="jaa-build-info">
            <div>
              <dt>Version</dt>
              <dd>{VERSION}</dd>
            </div>
            <div>
              <dt>Build</dt>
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
      </Disclosure>

      <Dialog
        open={deleteOpen}
        title="Delete your account?"
        description="Your CV, details, answers and applications are removed for good."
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
              Delete for good
            </Button>
          </>
        }
      >
        <div className="jaa-stack jaa-stack--tight">
          <p>Tip: download your data first if you want a copy.</p>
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

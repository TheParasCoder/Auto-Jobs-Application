import { useState, type ReactNode } from 'react';
import { Button } from '../../components';
import { signOut } from '../../lib/auth';
import { API_ORIGIN, TARGET, VERSION } from '../../lib/config';
import { useShell } from '../../state/shell';

/**
 * Account screen. The shell version covers who is signed in, sign out and build information; sign out
 * everywhere, data export and account deletion are added by the account work. Keep the file path and
 * the export name: the app shell (src/sidepanel/App.tsx) imports `AccountScreen` from here.
 */
export function AccountScreen(): ReactNode {
  const { me } = useShell();
  const [leaving, setLeaving] = useState(false);

  return (
    <div className="jaa-stack">
      <h2>Account</h2>
      <div className="jaa-card jaa-stack jaa-stack--tight">
        <p>
          Signed in as <strong>{me.user.email}</strong>
        </p>
        <div>
          <Button
            busy={leaving}
            onClick={() => {
              setLeaving(true);
              // Works offline too: the session is always forgotten on this device.
              void signOut().finally(() => setLeaving(false));
            }}
          >
            Sign out
          </Button>
        </div>
      </div>
      <div className="jaa-card jaa-stack jaa-stack--tight">
        <h3>About this build</h3>
        <p className="jaa-build-info">
          Version {VERSION} · {TARGET}
          <br />
          {API_ORIGIN}
        </p>
      </div>
    </div>
  );
}

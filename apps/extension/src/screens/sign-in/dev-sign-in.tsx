// Dev-only sign-in option. This module is imported statically but used only inside
// `if (__JAA_DEV_AUTH__) { ... }`, so the production build drops it completely; the artifact check
// searches every production file for the marker below (and for the button text) to prove it.
import type { ReactNode } from 'react';
import { Button } from '../../components';

export const DEV_ONLY_MARKER = 'JAA_DEV_ONLY_MARKER';
export const DEV_PROVIDER_ID = 'dev';

export interface DevSignInButtonProps {
  disabled: boolean;
  busy: boolean;
  onSignIn: () => void;
}

export function DevSignInButton({ disabled, busy, onSignIn }: DevSignInButtonProps): ReactNode {
  return (
    <div className="jaa-stack jaa-stack--tight" data-build-marker={DEV_ONLY_MARKER}>
      <Button block disabled={disabled} busy={busy} onClick={onSignIn}>
        Use a demo account
      </Button>
      <p className="jaa-hint">Test builds only: opens a page that lists the seeded demo accounts.</p>
    </div>
  );
}

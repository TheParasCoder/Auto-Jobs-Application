import { useState, type ReactNode } from 'react';
import { Banner, Button, Journey } from '../../components';
import { GOOGLE_PROVIDER_ID, GOOGLE_START_PATH, listAuthProviders, signIn } from '../../lib/auth';
import { PRODUCT_NAME, PRODUCT_TAGLINE } from '../../lib/config';
import type { SessionEndReason } from '../../lib/session-store';
import { announce } from '../../state/announce';
import { useOnline } from '../../state/online';
import { useQuery } from '../../state/query';
import { DEV_PROVIDER_ID, DevSignInButton } from './dev-sign-in';

export interface SignInScreenProps {
  /** Why the previous session ended, if there was one. */
  endReason?: SessionEndReason | null;
}

type View =
  | { kind: 'idle' }
  | { kind: 'waiting'; provider: string }
  | { kind: 'cancelled' }
  | { kind: 'busy' }
  | { kind: 'error'; message: string };

const END_MESSAGES: Record<SessionEndReason, string | null> = {
  expired: 'Your session ended. Sign in again to continue.',
  revoked: 'This session was ended, so you were signed out. Sign in again to continue.',
  signed_out: null,
  deleted: 'Your account and all its data were deleted. Sign in again to start fresh.',
};

export function SignInScreen({ endReason = null }: SignInScreenProps): ReactNode {
  const online = useOnline();
  const [view, setView] = useState<View>({ kind: 'idle' });
  // Only real options are offered: the server says which providers it has.
  const providers = useQuery('authProviders', (signal) => listAuthProviders(signal), { enabled: online });

  const waiting = view.kind === 'waiting';
  const start = (provider: string, startPath: string): void => {
    if (waiting) return;
    setView({ kind: 'waiting', provider });
    void signIn(startPath).then((outcome) => {
      switch (outcome.status) {
        case 'signed_in':
          // The session change replaces this screen.
          announce('Signed in');
          setView({ kind: 'idle' });
          break;
        case 'cancelled':
          setView({ kind: 'cancelled' });
          break;
        case 'busy':
          setView({ kind: 'busy' });
          break;
        case 'offline':
          setView({ kind: 'idle' });
          break;
        case 'error':
          setView({ kind: 'error', message: outcome.message });
          break;
      }
    });
  };

  let devOption: ReactNode = null;
  if (__JAA_DEV_AUTH__) {
    // The start path of the dev option comes from the server: this bundle never spells it out.
    const devProvider = providers.data?.find((provider) => provider.id === DEV_PROVIDER_ID);
    if (devProvider !== undefined) {
      devOption = (
        <DevSignInButton
          disabled={!online || waiting}
          busy={waiting && view.provider === DEV_PROVIDER_ID}
          onSignIn={() => start(DEV_PROVIDER_ID, devProvider.startPath)}
        />
      );
    }
  }

  const googleStartPath =
    providers.data?.find((provider) => provider.id === GOOGLE_PROVIDER_ID)?.startPath ?? GOOGLE_START_PATH;
  const endMessage = endReason === null ? null : END_MESSAGES[endReason];

  return (
    <div className="jaa-sign-in">
      <img className="jaa-sign-in__logo" src="./icons/icon-48.png" alt="" width="48" height="48" />
      <div className="jaa-stack jaa-stack--tight">
        <h1>{PRODUCT_NAME}</h1>
        <p className="jaa-muted">{PRODUCT_TAGLINE}</p>
      </div>

      {endMessage === null || view.kind !== 'idle' ? null : (
        <Banner tone={endReason === 'deleted' ? 'success' : 'warning'} title={endMessage} />
      )}
      {!online ? (
        <Banner tone="warning" title="You are offline">
          Connect to the internet to sign in.
        </Banner>
      ) : null}
      {view.kind === 'error' ? (
        <Banner tone="danger" title="Sign-in did not work">
          {view.message}
        </Banner>
      ) : null}
      {view.kind === 'cancelled' ? <Banner tone="info" title="Sign-in was cancelled" /> : null}
      {view.kind === 'busy' ? (
        <Banner tone="info" title="A sign-in window is already open">
          Finish or close it, then try again.
        </Banner>
      ) : null}
      {waiting ? (
        <Banner tone="info" title="Waiting for the sign-in window">
          Finish signing in there. Closing that window cancels the sign-in.
        </Banner>
      ) : null}

      <div className="jaa-stack jaa-stack--tight">
        <Button
          variant="primary"
          block
          disabled={!online || waiting}
          busy={waiting && view.provider === GOOGLE_PROVIDER_ID}
          onClick={() => start(GOOGLE_PROVIDER_ID, googleStartPath)}
        >
          Continue with Google
        </Button>
        {devOption}
      </div>

      <Journey current="signin" />

      <p className="jaa-hint">
        A Google window opens to sign you in. We never see your password. Nothing is searched or sent until
        you ask.
      </p>
    </div>
  );
}

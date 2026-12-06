import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Banner,
  Button,
  ErrorState,
  LiveRegion,
  Skeleton,
  TabPanel,
  Tabs,
  type TabItem,
} from '../components';
import { isNetworkFailure } from '../lib/api-client';
import { signOut } from '../lib/auth';
import { API_ORIGIN, nonProductionLabel, PRODUCT_NAME } from '../lib/config';
import { readPrefs, updatePrefs } from '../lib/prefs';
import type { Me } from '@jaa/contracts';
import { AccountScreen } from '../screens/account';
import { FindJobsScreen } from '../screens/find-jobs';
import { HistoryScreen } from '../screens/history';
import { PreferencesScreen } from '../screens/preferences';
import { ReviewCvScreen } from '../screens/review-cv';
import { ReviewQueueScreen } from '../screens/review-queue';
import { SignInScreen } from '../screens/sign-in';
import { useMe } from '../state/api';
import { useOnline } from '../state/online';
import { SessionProvider, useSessionState } from '../state/session';
import { firstIncompleteStep, isScreenId, ShellContext, type ScreenId, type Shell } from '../state/shell';
import { HeaderCounters } from './HeaderCounters';

const TAB_PREFIX = 'jaa-main';
const DEFAULT_SCREEN: ScreenId = 'find-jobs';

/** Screens that need a finished onboarding (an approved profile and a completed questionnaire). */
const NEEDS_ONBOARDING: readonly ScreenId[] = ['find-jobs', 'review-queue'];

const TAB_LABELS: readonly { id: Exclude<ScreenId, 'account'>; label: string }[] = [
  { id: 'review-cv', label: 'Review CV' },
  { id: 'preferences', label: 'Preferences' },
  { id: 'find-jobs', label: 'Find Jobs' },
  { id: 'review-queue', label: 'Review Queue' },
  { id: 'history', label: 'History' },
];

const SCREENS: Record<ScreenId, () => ReactNode> = {
  'review-cv': ReviewCvScreen,
  preferences: PreferencesScreen,
  'find-jobs': FindJobsScreen,
  'review-queue': ReviewQueueScreen,
  history: HistoryScreen,
  account: AccountScreen,
};

const isLocked = (screen: ScreenId, me: Me): boolean =>
  !me.onboarding.complete && NEEDS_ONBOARDING.includes(screen);

function BuildBanner(): ReactNode {
  const label = nonProductionLabel();
  if (label === null) return null;
  return (
    <Banner tone="info" title={label}>
      Not the published product. It talks to <span className="jaa-build-info">{API_ORIGIN}</span>.
    </Banner>
  );
}

function OfflineBanner(): ReactNode {
  return (
    <Banner tone="warning" title="You are offline">
      You can still read what was already loaded. Changes are disabled until the connection is back.
    </Banner>
  );
}

function Frame({ children, banners }: { children: ReactNode; banners?: ReactNode }): ReactNode {
  return (
    <div className="jaa-app">
      <div className="jaa-banners">
        <BuildBanner />
        {banners}
      </div>
      {children}
    </div>
  );
}

function SignedIn(): ReactNode {
  const me = useMe();
  const online = useOnline();
  const [chosen, setChosen] = useState<ScreenId | null>(null);
  const [lastTab, setLastTab] = useState<ScreenId | null | undefined>(undefined);

  useEffect(() => {
    let active = true;
    readPrefs().then(
      (prefs) => {
        if (active) setLastTab(isScreenId(prefs.lastTab) ? prefs.lastTab : null);
      },
      () => {
        if (active) setLastTab(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const data = me.data;
  // On open: the first onboarding step that still needs the user, else the tab that was open last.
  // A screen the user picked wins, unless onboarding does not allow it (yet, or any more).
  const screen = useMemo((): ScreenId | null => {
    if (data === undefined || lastTab === undefined) return null;
    if (chosen !== null && !isLocked(chosen, data)) return chosen;
    const step = firstIncompleteStep(data.onboarding);
    if (step !== null) return step;
    return lastTab !== null && lastTab !== 'account' && !isLocked(lastTab, data) ? lastTab : DEFAULT_SCREEN;
  }, [data, lastTab, chosen]);

  const navigate = useCallback(
    (next: ScreenId): void => {
      if (data !== undefined && isLocked(next, data)) return;
      setChosen(next);
      // The account view is reached from the header and is not a place to come back to.
      if (next !== 'account') void updatePrefs({ lastTab: next }).catch(() => undefined);
    },
    [data],
  );

  const refreshMe = me.refetch;
  const shell = useMemo(
    (): Shell | null =>
      data === undefined || screen === null ? null : { me: data, refreshMe, screen, navigate, online },
    [data, refreshMe, screen, navigate, online],
  );

  const banners = online ? null : <OfflineBanner />;

  if (data === undefined || shell === null || screen === null) {
    return (
      <Frame banners={banners}>
        <main className="jaa-main">
          {me.status === 'error' ? (
            <div className="jaa-stack">
              <ErrorState
                title="Your account could not be loaded"
                error={me.error}
                onRetry={me.refetch}
                retryDisabled={!online && isNetworkFailure(me.error)}
              />
              <div>
                <Button onClick={() => void signOut()}>Sign out</Button>
              </div>
            </div>
          ) : (
            <Skeleton lines={4} label="Loading your account" />
          )}
        </main>
      </Frame>
    );
  }

  const tabs: TabItem<ScreenId>[] = TAB_LABELS.map(({ id, label }) => {
    const locked = isLocked(id, data);
    return {
      id,
      label,
      disabled: locked,
      ...(locked ? { disabledReason: 'Approve your profile and finish Preferences first' } : {}),
    };
  });
  const ActiveScreen = SCREENS[screen];
  const step = firstIncompleteStep(data.onboarding);

  return (
    <ShellContext value={shell}>
      <Frame banners={banners}>
        <header className="jaa-header">
          <h1 className="jaa-header__title">{PRODUCT_NAME}</h1>
          <Button
            size="sm"
            variant="ghost"
            aria-current={screen === 'account' ? 'page' : undefined}
            onClick={() => navigate('account')}
          >
            Account
          </Button>
          <div className="jaa-header__counters">
            <HeaderCounters />
          </div>
        </header>
        <nav aria-label="Sections">
          <Tabs label="Sections" tabs={tabs} activeId={screen} onChange={navigate} idPrefix={TAB_PREFIX} />
        </nav>
        <main className="jaa-main">
          <div className="jaa-stack">
            {step === null ? null : (
              <Banner tone="info" title="Finish setting up before you search">
                {step === 'review-cv'
                  ? 'Step 1: upload your CV, check what was read from it and approve your profile.'
                  : 'Step 2: complete Preferences so your answers are ready for applications.'}{' '}
                Find Jobs and Review Queue open after that.
              </Banner>
            )}
            {screen === 'account' ? (
              <section aria-label="Account">
                <ActiveScreen />
              </section>
            ) : (
              <TabPanel idPrefix={TAB_PREFIX} tabId={screen}>
                <ActiveScreen />
              </TabPanel>
            )}
          </div>
        </main>
      </Frame>
    </ShellContext>
  );
}

function Root(): ReactNode {
  const session = useSessionState();
  const online = useOnline();
  if (session.status === 'loading') {
    return (
      <Frame>
        <main className="jaa-main">
          <Skeleton lines={3} label="Opening" />
        </main>
      </Frame>
    );
  }
  if (session.status === 'signed_out') {
    return (
      <Frame banners={online ? null : <OfflineBanner />}>
        <main>
          <SignInScreen endReason={session.endReason} />
        </main>
      </Frame>
    );
  }
  // Keyed by user: nothing rendered for one account survives a switch to another.
  return <SignedIn key={session.user.id} />;
}

export function App(): ReactNode {
  return (
    <SessionProvider>
      <LiveRegion />
      <Root />
    </SessionProvider>
  );
}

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
import { useApiQuery, useMe } from '../state/api';
import { useOnline } from '../state/online';
import { SessionProvider, useSessionState } from '../state/session';
import {
  firstIncompleteStep,
  isScreenId,
  onboardingGaps,
  ShellContext,
  type OnboardingGap,
  type ScreenId,
  type Shell,
} from '../state/shell';
import { HeaderCounters } from './HeaderCounters';

const TAB_PREFIX = 'jaa-main';
const DEFAULT_SCREEN: ScreenId = 'find-jobs';
/** Where to go when the screen that would open is locked. Never locked itself. */
const SETUP_SCREEN: ScreenId = 'review-cv';
/** How often the shell asks whether the operator's kill switch is engaged. */
export const POLICY_POLL_MS = 60_000;

/** Screens that need a finished onboarding (the server's `onboarding.complete`). */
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

/** What the setup banner says about the first thing that is still missing. */
const GAP_BANNER: Readonly<Record<OnboardingGap, string>> = {
  profile:
    'Step 1: upload your CV, check what was read from it, choose it with "Use this CV" and approve your profile.',
  'cv-file':
    'Step 1 is not finished: no CV file has been read yet. Upload a PDF or DOCX under Review CV, then choose it with "Use this CV".',
  'active-cv':
    'Step 1 is not finished. Choose the CV to use: press "Use this CV" under Review CV. Uploading a file does not choose it.',
  preferences: 'Step 2: complete Preferences so your answers are ready for applications.',
  other: 'Setup is not finished yet. Check Review CV and Preferences.',
};

/** The same things as short to-do items, for the reason on a locked tab. */
const GAP_TODO: Readonly<Record<OnboardingGap, string>> = {
  profile: 'approve your profile',
  'cv-file': 'upload a CV file that can be read',
  'active-cv': 'choose the CV to use',
  preferences: 'complete Preferences',
  other: 'finish setting up',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Answers are not schema-checked on the client: read the one flag the shell needs defensively. */
const globalKillSwitch = (policy: unknown): boolean =>
  isRecord(policy) && isRecord(policy['killSwitch']) && policy['killSwitch']['global'] === true;

function KillSwitchBanner(): ReactNode {
  return (
    <Banner tone="warning" title="Automatic sending is switched off">
      The service operator has stopped automatic sending for everyone, so Auto Apply sends nothing for now.
      You can still search, prepare applications and apply by hand.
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
  // Re-read while the panel is open (and at once after a refused write, see useApiMutation), so an
  // engaged kill switch is stated once for every screen instead of one error per action.
  const policy = useApiQuery('policyGet', undefined, { staleMs: POLICY_POLL_MS, pollMs: POLICY_POLL_MS });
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
    const wanted = lastTab !== null && lastTab !== 'account' ? lastTab : DEFAULT_SCREEN;
    // Never land on a screen whose own tab is disabled.
    return isLocked(wanted, data) ? SETUP_SCREEN : wanted;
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

  const banners = (
    <>
      {online ? null : <OfflineBanner />}
      {globalKillSwitch(policy.data) ? <KillSwitchBanner /> : null}
    </>
  );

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

  const gaps = onboardingGaps(data.onboarding);
  const firstGap = gaps[0];
  const lockReason = `Not available yet. Still to do: ${gaps.map((gap) => GAP_TODO[gap]).join(', ')}.`;
  const tabs: TabItem<ScreenId>[] = TAB_LABELS.map(({ id, label }) => {
    const locked = isLocked(id, data);
    return { id, label, disabled: locked, ...(locked ? { disabledReason: lockReason } : {}) };
  });
  const ActiveScreen = SCREENS[screen];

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
            {firstGap === undefined ? null : (
              <Banner tone="info" title="Finish setting up before you search">
                {GAP_BANNER[firstGap]} Find Jobs and Review Queue open when setup is complete.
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

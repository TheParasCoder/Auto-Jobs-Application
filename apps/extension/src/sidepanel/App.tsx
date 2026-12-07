import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AvatarMenu,
  Banner,
  Button,
  ErrorState,
  Icon,
  LiveRegion,
  Skeleton,
  TabPanel,
  Tabs,
  type TabItem,
} from '../components';
import { isNetworkFailure } from '../lib/api-client';
import { signOut } from '../lib/auth';
import { API_ORIGIN, nonProductionLabel, PRODUCT_NAME } from '../lib/config';
import { readKillSwitch } from '../lib/kill-switch';
import { readPrefs, updatePrefs } from '../lib/prefs';
import { AccountScreen } from '../screens/account';
import { FindJobsScreen } from '../screens/find-jobs';
import { HistoryScreen } from '../screens/history';
import { HomeScreen, SetupCard } from '../screens/home';
import { ReviewQueueScreen } from '../screens/review-queue';
import { SignInScreen } from '../screens/sign-in';
import { useApiQuery, useMe } from '../state/api';
import { useOnline } from '../state/online';
import { SessionProvider, useSessionState } from '../state/session';
import { firstIncompleteStep, ShellContext, useShell, type ScreenId, type Shell } from '../state/shell';
import { FEATURE_PLACES, parsePlace, tabOf, TABS, type Place, type TabId } from './places';
import { ProfileTab } from './ProfileTab';

const TAB_PREFIX = 'jaa-main';
const APPLIED_PREFIX = 'jaa-applied';
const DEFAULT_PLACE: Place = 'home';
/** How often the shell asks whether the operator's kill switch is engaged. */
export const POLICY_POLL_MS = 60_000;

/** Small "not the published product" chip; nothing in the production build. */
function EnvBadge(): ReactNode {
  const label = nonProductionLabel();
  if (label === null) return null;
  return (
    <span className="jaa-env-badge" title={`Not the published product. Server: ${API_ORIGIN}`}>
      {label}
    </span>
  );
}

function KillSwitchBanner(): ReactNode {
  return (
    <Banner tone="warning" title="Automatic sending is switched off">
      Nothing is sent automatically for now. You can still find jobs and apply yourself.
    </Banner>
  );
}

function OfflineBanner(): ReactNode {
  return (
    <Banner tone="warning" icon="wifi" title="You are offline">
      You can still look around. Connect again to save changes or apply.
    </Banner>
  );
}

function Header({ children }: { children?: ReactNode }): ReactNode {
  return (
    <header className="jaa-header">
      <span className="jaa-header__logo">
        <Icon name="briefcase" size={20} />
      </span>
      <div className="jaa-header__text">
        <h1 className="jaa-header__title">{PRODUCT_NAME}</h1>
        <EnvBadge />
      </div>
      {children}
    </header>
  );
}

function Frame({
  children,
  banners,
  header,
}: {
  children: ReactNode;
  banners?: ReactNode;
  header?: ReactNode;
}): ReactNode {
  return (
    <div className="jaa-app">
      {header}
      <div className="jaa-banners">{banners}</div>
      {children}
    </div>
  );
}

/** Applied: the review queue and the history as two segments of one tab. */
function AppliedTab({ place, setupDone }: { place: Place; setupDone: boolean }): ReactNode {
  const { navigate } = useShell();
  const segment: 'review-queue' | 'history' = place === 'history' ? 'history' : 'review-queue';
  return (
    <div className="jaa-stack">
      <Tabs
        label="Applied"
        variant="segmented"
        idPrefix={APPLIED_PREFIX}
        activeId={segment}
        onChange={navigate}
        tabs={[
          { id: 'review-queue', label: 'To do', icon: 'clock' },
          { id: 'history', label: 'History', icon: 'check-circle' },
        ]}
      />
      <TabPanel idPrefix={APPLIED_PREFIX} tabId={segment}>
        {segment === 'history' ? (
          <HistoryScreen />
        ) : setupDone ? (
          <ReviewQueueScreen />
        ) : (
          <SetupCard
            title="Almost there!"
            text="Finish your profile first. Then your applications show up here."
          />
        )}
      </TabPanel>
    </div>
  );
}

function PlaceView({ place, setupDone }: { place: Place; setupDone: boolean }): ReactNode {
  switch (place) {
    case 'home':
      return <HomeScreen />;
    case 'review-cv':
    case 'preferences':
      return <ProfileTab />;
    case 'find-jobs':
      return setupDone ? (
        <FindJobsScreen />
      ) : (
        <SetupCard
          title="Almost ready to find jobs"
          text="Finish your profile first. It takes a few minutes."
        />
      );
    case 'review-queue':
    case 'history':
      return <AppliedTab place={place} setupDone={setupDone} />;
    case 'account':
      return <AccountScreen />;
  }
}

function SignedIn(): ReactNode {
  const me = useMe();
  const online = useOnline();
  // Re-read while the panel is open (and at once after a refused write, see useApiMutation), so an
  // engaged kill switch is stated once for every screen instead of one error per action.
  const policy = useApiQuery('policyGet', undefined, { staleMs: POLICY_POLL_MS, pollMs: POLICY_POLL_MS });
  const [chosen, setChosen] = useState<Place | null>(null);
  const [lastPlace, setLastPlace] = useState<Place | null | undefined>(undefined);
  const [beforeAccount, setBeforeAccount] = useState<Place>(DEFAULT_PLACE);

  useEffect(() => {
    let active = true;
    readPrefs().then(
      (prefs) => {
        if (active) setLastPlace(parsePlace(prefs.lastTab));
      },
      () => {
        if (active) setLastPlace(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const data = me.data;
  // On open: the first setup step that still needs the user, else the place that was open last.
  // A place the user picked always wins; a screen that needs setup shows the setup card instead.
  const place = useMemo((): Place | null => {
    if (data === undefined || lastPlace === undefined) return null;
    if (chosen !== null) return chosen;
    const step = firstIncompleteStep(data.onboarding);
    if (step !== null) return step;
    return lastPlace ?? DEFAULT_PLACE;
  }, [data, lastPlace, chosen]);

  const go = useCallback(
    (next: Place): void => {
      if (next === 'account' && place !== null && place !== 'account') setBeforeAccount(place);
      setChosen(next);
      // The account view is reached from the header and is not a place to come back to.
      if (next !== 'account') void updatePrefs({ lastTab: next }).catch(() => undefined);
    },
    [place],
  );
  const navigate = useCallback((next: ScreenId): void => go(next), [go]);

  // Screens that read `me.features` must not work from the copy loaded when the panel opened: load
  // `me` again each time one of them opens (the first load is the panel's own).
  const refreshMe = me.refetch;
  const opened = useRef<Place | null>(null);
  useEffect(() => {
    if (place === null) return;
    const previous = opened.current;
    opened.current = place;
    if (previous !== null && previous !== place && FEATURE_PLACES.has(place)) refreshMe();
  }, [place, refreshMe]);

  const shell = useMemo(
    (): Shell | null =>
      data === undefined || place === null
        ? null
        : // Home has no screen id of its own yet: it reports the Find Jobs screen it leads to.
          { me: data, refreshMe, screen: place === 'home' ? 'find-jobs' : place, navigate, online },
    [data, refreshMe, place, navigate, online],
  );

  const banners = (
    <>
      {online ? null : <OfflineBanner />}
      {readKillSwitch(policy.data).global ? <KillSwitchBanner /> : null}
    </>
  );

  if (data === undefined || shell === null || place === null) {
    return (
      <Frame banners={banners} header={<Header />}>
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
                <Button icon="logout" onClick={() => void signOut()}>
                  Sign out
                </Button>
              </div>
            </div>
          ) : (
            <Skeleton lines={4} label="Loading your account" />
          )}
        </main>
      </Frame>
    );
  }

  const setupDone = data.onboarding.complete;
  const activeTab = tabOf(place);
  const tabs: TabItem<TabId>[] = TABS.map(({ id, label, icon }) => ({ id, label, icon }));
  const openTab = (tab: TabId): void => {
    if (tab === activeTab) return;
    switch (tab) {
      case 'home':
        go('home');
        break;
      case 'profile':
        go(firstIncompleteStep(data.onboarding) ?? 'review-cv');
        break;
      case 'jobs':
        go('find-jobs');
        break;
      case 'applied':
        go('review-queue');
        break;
    }
  };

  const header = (
    <Header>
      <AvatarMenu
        name={data.user.displayName}
        email={data.user.email}
        current={place === 'account'}
        items={[
          { id: 'account', label: 'My account', icon: 'user', onSelect: () => go('account') },
          {
            id: 'sign-out',
            label: 'Sign out',
            icon: 'logout',
            tone: 'danger',
            onSelect: () => void signOut(),
          },
        ]}
      />
    </Header>
  );

  return (
    <ShellContext value={shell}>
      <Frame banners={banners} header={header}>
        <main className="jaa-main">
          {activeTab === null ? (
            <section className="jaa-stack" aria-label="Account">
              <div>
                <Button variant="ghost" size="sm" icon="arrow-left" onClick={() => go(beforeAccount)}>
                  Back
                </Button>
              </div>
              <PlaceView place={place} setupDone={setupDone} />
            </section>
          ) : (
            <TabPanel idPrefix={TAB_PREFIX} tabId={activeTab}>
              <PlaceView place={place} setupDone={setupDone} />
            </TabPanel>
          )}
        </main>
        <nav className="jaa-tabbar" aria-label="Sections">
          <Tabs
            label="Sections"
            variant="nav"
            tabs={tabs}
            activeId={activeTab ?? ('none' as TabId)}
            onChange={openTab}
            idPrefix={TAB_PREFIX}
          />
        </nav>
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
      <div className="jaa-app jaa-app--signed-out">
        <EnvBadge />
        <div className="jaa-banners">{online ? null : <OfflineBanner />}</div>
        <main>
          <SignInScreen endReason={session.endReason} />
        </main>
      </div>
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

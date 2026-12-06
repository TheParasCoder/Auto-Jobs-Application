// Where the panel can be. A place is a screen id (what screens pass to `navigate`) or Home.
// The four tabs of the bottom bar group them: Profile = Review CV + Preferences (the setup wizard),
// Applied = Review Queue + History, Account opens from the avatar and belongs to no tab.
import type { IconName } from '../components';
import { isScreenId, type ScreenId } from '../state/shell';

export type Place = ScreenId | 'home';
export type TabId = 'home' | 'profile' | 'jobs' | 'applied';

export const TABS: readonly { id: TabId; label: string; icon: IconName }[] = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'profile', label: 'Profile', icon: 'user' },
  { id: 'jobs', label: 'Jobs', icon: 'briefcase' },
  { id: 'applied', label: 'Applied', icon: 'check-circle' },
];

const TAB_OF: Readonly<Record<Place, TabId | null>> = {
  home: 'home',
  'review-cv': 'profile',
  preferences: 'profile',
  'find-jobs': 'jobs',
  'review-queue': 'applied',
  history: 'applied',
  account: null,
};

export function tabOf(place: Place): TabId | null {
  return TAB_OF[place];
}

/** Places whose screens read `me.features` or policy: `me` is loaded again when one opens. */
export const FEATURE_PLACES: ReadonlySet<Place> = new Set<Place>(['find-jobs', 'review-queue', 'history']);

/** Places whose screen needs a finished setup (the server's `onboarding.complete`). */
export const NEEDS_SETUP: ReadonlySet<Place> = new Set<Place>(['find-jobs', 'review-queue']);

/** Reads the remembered place; older builds stored screen ids, which are still places. */
export function parsePlace(value: unknown): Place | null {
  if (value === 'home') return 'home';
  return isScreenId(value) && value !== 'account' ? value : null;
}

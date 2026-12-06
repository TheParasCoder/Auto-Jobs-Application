import type { ReactNode } from 'react';
import { EmptyState } from '../../components';

/**
 * Placeholder for the Find Jobs screen. Keep the file path and the export name: the app shell
 * (src/sidepanel/App.tsx) imports `FindJobsScreen` from here. Use `useShell()` from state/shell for the
 * signed-in user, onboarding state, navigation and the online flag.
 */
export function FindJobsScreen(): ReactNode {
  return (
    <EmptyState
      title="Find Jobs"
      description="Search approved employer job boards and open the big job portals. This screen is not built yet."
    />
  );
}

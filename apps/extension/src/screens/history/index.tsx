import type { ReactNode } from 'react';
import { EmptyState } from '../../components';

/**
 * Placeholder for the History screen. Keep the file path and the export name: the app shell
 * (src/sidepanel/App.tsx) imports `HistoryScreen` from here. Use `useShell()` from state/shell for the
 * signed-in user, onboarding state, navigation and the online flag.
 */
export function HistoryScreen(): ReactNode {
  return (
    <EmptyState
      title="History"
      description="Every application with its current status. This screen is not built yet."
    />
  );
}

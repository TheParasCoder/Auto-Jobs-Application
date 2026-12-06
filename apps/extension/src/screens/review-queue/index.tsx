import type { ReactNode } from 'react';
import { EmptyState } from '../../components';

/**
 * Placeholder for the Review Queue screen. Keep the file path and the export name: the app shell
 * (src/sidepanel/App.tsx) imports `ReviewQueueScreen` from here. Use `useShell()` from state/shell for the
 * signed-in user, onboarding state, navigation and the online flag.
 */
export function ReviewQueueScreen(): ReactNode {
  return (
    <EmptyState
      title="Review Queue"
      description="Applications that are waiting for your review. This screen is not built yet."
    />
  );
}

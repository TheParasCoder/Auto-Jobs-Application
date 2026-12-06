import type { ReactNode } from 'react';
import { EmptyState } from '../../components';

/**
 * Placeholder for the Review CV screen. Keep the file path and the export name: the app shell
 * (src/sidepanel/App.tsx) imports `ReviewCvScreen` from here. Use `useShell()` from state/shell for the
 * signed-in user, onboarding state, navigation and the online flag.
 */
export function ReviewCvScreen(): ReactNode {
  return (
    <EmptyState
      title="Review CV"
      description="Upload your CV and check what was read from it. This screen is not built yet."
    />
  );
}

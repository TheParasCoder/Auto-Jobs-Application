import type { ReactNode } from 'react';
import { EmptyState } from '../../components';

/**
 * Placeholder for the Preferences and answers screen. Keep the file path and the export name: the app shell
 * (src/sidepanel/App.tsx) imports `PreferencesScreen` from here. Use `useShell()` from state/shell for the
 * signed-in user, onboarding state, navigation and the online flag.
 */
export function PreferencesScreen(): ReactNode {
  return (
    <EmptyState
      title="Preferences and answers"
      description="Tell us what you are looking for and answer the common application questions once. This screen is not built yet."
    />
  );
}

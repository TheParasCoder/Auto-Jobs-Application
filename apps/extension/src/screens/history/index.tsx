// History: every application with exactly one current status, as a simple timeline. The shell shows
// it on its own when setup is not finished yet; afterwards it is the Done part of Applied.
import type { ReactNode } from 'react';
import { ScreenTitle } from '../../components';
import { HistoryList } from './HistoryList';

export { FILTERS, filterFromValue, HistoryList } from './HistoryList';

/** The app shell imports this name from this path. It takes no props. */
export function HistoryScreen(): ReactNode {
  return (
    <div className="jaa-stack jaa-rq-screen">
      <ScreenTitle
        title="History"
        subtitle="All your jobs and how they went, newest first."
        icon="check-circle"
      />
      <HistoryList />
    </div>
  );
}

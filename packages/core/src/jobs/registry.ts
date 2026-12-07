import type { JobKind } from '@jaa/contracts';

import { applicationPrepareHandler } from '../auto-apply/prepare';
import { cvProcessHandler, storagePurgeHandler } from '../cv/handlers';
import { feedRefreshHandler, searchExecuteHandler } from '../discovery/handlers';
import { maintenanceSweepHandler } from '../maintenance/handlers';
import { applicationReconcileHandler, applicationSubmitHandler } from '../runs/handlers';
import type { JobHandler } from './types';

/** One handler per job kind (40-worker section 2). The record type makes a missing kind a compile error. */
export const jobHandlers: Record<JobKind, JobHandler> = {
  'cv.process': cvProcessHandler,
  'feed.refresh': feedRefreshHandler,
  'search.execute': searchExecuteHandler,
  'application.submit': applicationSubmitHandler,
  'application.reconcile': applicationReconcileHandler,
  'storage.purge': storagePurgeHandler,
  'maintenance.sweep': maintenanceSweepHandler,
  'application.prepare': applicationPrepareHandler,
};

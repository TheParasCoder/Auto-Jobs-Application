import type { JobHandler } from '../jobs/types';
import { runMaintenanceSweep } from './sweep';

/**
 * `maintenance.sweep`. Safe to run twice and at any time. A step that fails is logged and the others
 * still run, so the job itself only fails when it is told to stop (shutdown, timeout).
 */
export const maintenanceSweepHandler: JobHandler = async (ctx, _payload, meta) => {
  await runMaintenanceSweep(ctx, { signal: meta.signal });
};

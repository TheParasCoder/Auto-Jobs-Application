import { AppError } from '@jaa/platform';

import type { JobHandler } from '../jobs/types';

// Placeholder until the owning slice is implemented: the registry needs the names from the start.
function notImplemented(): never {
  throw new AppError('internal_error', undefined, { details: { detail: 'not implemented' } });
}

export const feedRefreshHandler: JobHandler = async () => notImplemented();

export const searchExecuteHandler: JobHandler = async () => notImplemented();

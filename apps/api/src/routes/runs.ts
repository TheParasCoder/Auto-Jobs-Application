// Auto runs: preview, start, current, get, pause, resume, stop, events.
import { routes } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import {
  getCurrentRun,
  getRun,
  listRunEvents,
  pauseRun,
  previewAutoRun,
  resumeRun,
  startAutoRun,
  stopRun,
} from '@jaa/core';
import type { FastifyInstance } from 'fastify';

import { registerRoute } from '../http/route';

export function registerRunsRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerRoute(app, ctx, routes.autoRunPreview, ({ auth, body }) => previewAutoRun(ctx, auth.userId, body));
  // A run never starts implicitly: the body must carry the acknowledgement of the current consent text.
  registerRoute(app, ctx, routes.autoRunStart, ({ auth, body }) => startAutoRun(ctx, auth.userId, body));
  registerRoute(app, ctx, routes.autoRunCurrent, async ({ auth }) => ({
    run: await getCurrentRun(ctx, auth.userId),
  }));
  registerRoute(app, ctx, routes.autoRunGet, ({ auth, params }) => getRun(ctx, auth.userId, params.runId));

  registerRoute(app, ctx, routes.autoRunPause, ({ auth, params }) =>
    pauseRun(ctx, auth.userId, params.runId),
  );
  registerRoute(app, ctx, routes.autoRunResume, ({ auth, params }) =>
    resumeRun(ctx, auth.userId, params.runId),
  );
  registerRoute(app, ctx, routes.autoRunStop, ({ auth, params }) => stopRun(ctx, auth.userId, params.runId));

  registerRoute(app, ctx, routes.autoRunEvents, ({ auth, params, query }) =>
    listRunEvents(ctx, auth.userId, params.runId, query),
  );
}

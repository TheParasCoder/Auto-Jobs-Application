// The guided journey: the Home summary and the Auto apply switch.
import { routes } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import { getAutoApplyState, getHomeSummary, switchAutoApply } from '@jaa/core';
import type { FastifyInstance } from 'fastify';

import { registerRoute } from '../http/route';

export function registerJourneyRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerRoute(app, ctx, routes.homeSummary, ({ auth }) => getHomeSummary(ctx, auth.userId));
  registerRoute(app, ctx, routes.autoApplyGet, ({ auth }) => getAutoApplyState(ctx, auth.userId));
  // Turning it on needs the consent payload of a run start (the first time); off pauses the open run.
  registerRoute(app, ctx, routes.autoApplySwitch, ({ auth, body }) =>
    switchAutoApply(ctx, auth.userId, body),
  );
}

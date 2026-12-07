// Mounts every endpoint. Each slice file registers its part of the contract table; whatever a slice
// has not mounted yet is answered here with 503, behind the same guards, so a signed-out request to
// any session route is always 401 and never a 404 that reveals what exists.
import { ROUTE_LIST } from '@jaa/contracts';
import type { RouteDef } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import { AppError } from '@jaa/platform';
import type { FastifyInstance } from 'fastify';

import { routeSecurity } from '../http/route';
import { registerAccountRoutes } from './account';
import { registerApplicationsRoutes } from './applications';
import { registerAuthRoutes } from './auth';
import { registerDiscoveryRoutes } from './discovery';
import { registerHealthRoutes } from './health';
import { registerJourneyRoutes } from './journey';
import { registerPreferencesRoutes } from './preferences';
import { registerProfileRoutes } from './profile';
import { registerResumesRoutes } from './resumes';
import { registerRunsRoutes } from './runs';

export interface RegisterRoutesOptions {
  /** Build identifier reported by /readyz and /v1/meta (the commit sha in the image). */
  build: string;
  /** Mounted after the slices and before the placeholders (tests, the local lite stack). */
  extra?: (app: FastifyInstance, ctx: AppContext) => void;
}

function registerPlaceholder(app: FastifyInstance, route: RouteDef): void {
  app.route({
    method: route.method,
    url: route.path,
    config: { jaa: routeSecurity(route) },
    handler: async () => {
      throw new AppError('service_unavailable', 'This part of the service is not available yet.');
    },
  });
}

/** Route ids of the contract table that no slice has mounted (they answer 503). */
export function registerRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  options: RegisterRoutesOptions,
): string[] {
  registerHealthRoutes(app, ctx, options.build);
  registerAuthRoutes(app, ctx);
  registerResumesRoutes(app, ctx);
  registerProfileRoutes(app, ctx);
  registerPreferencesRoutes(app, ctx);
  registerDiscoveryRoutes(app, ctx);
  registerApplicationsRoutes(app, ctx);
  registerRunsRoutes(app, ctx);
  registerJourneyRoutes(app, ctx);
  registerAccountRoutes(app, ctx);
  options.extra?.(app, ctx);

  const missing: string[] = [];
  for (const route of ROUTE_LIST) {
    if (app.hasRoute({ method: route.method, url: route.path })) continue;
    registerPlaceholder(app, route);
    missing.push(route.id);
  }
  return missing;
}

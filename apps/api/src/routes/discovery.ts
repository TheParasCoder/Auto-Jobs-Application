// Discovery: portals, sources, searches, jobs, counters.
import { routes } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import {
  dismissJobDuplicate,
  getCounters,
  getJobDetail,
  getLatestSearchRun,
  getSearchRun,
  importManualJob,
  listPortals,
  listSearchResults,
  listSources,
  mergeJob,
  setJobRouteLabel,
  startSearch,
  unmergeJob,
} from '@jaa/core';
import type { FastifyInstance } from 'fastify';

import { registerRoute } from '../http/route';

export function registerDiscoveryRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerRoute(app, ctx, routes.portalsList, ({ auth }) => listPortals(ctx, auth.userId));
  registerRoute(app, ctx, routes.sourcesList, ({ auth }) => listSources(ctx, auth.userId));

  registerRoute(app, ctx, routes.searchStart, ({ auth, body }) => startSearch(ctx, auth.userId, body));
  registerRoute(app, ctx, routes.searchLatest, ({ auth }) => getLatestSearchRun(ctx, auth.userId));
  registerRoute(app, ctx, routes.searchGet, ({ auth, params }) =>
    getSearchRun(ctx, auth.userId, params.runId),
  );
  registerRoute(app, ctx, routes.searchResults, ({ auth, params, query }) =>
    listSearchResults(ctx, auth.userId, params.runId, query),
  );

  registerRoute(app, ctx, routes.jobImportManual, ({ auth, body }) =>
    importManualJob(ctx, auth.userId, body),
  );
  registerRoute(app, ctx, routes.jobGet, ({ auth, params }) => getJobDetail(ctx, auth.userId, params.jobId));
  registerRoute(app, ctx, routes.jobSetRouteLabel, ({ auth, params, body }) =>
    setJobRouteLabel(ctx, auth.userId, params.jobId, body.label),
  );
  registerRoute(app, ctx, routes.jobMerge, ({ auth, params, body }) =>
    mergeJob(ctx, auth.userId, params.jobId, body.intoJobId),
  );
  registerRoute(app, ctx, routes.jobUnmerge, ({ auth, params }) =>
    unmergeJob(ctx, auth.userId, params.jobId),
  );
  registerRoute(app, ctx, routes.jobDismissDuplicate, ({ auth, params, body }) =>
    dismissJobDuplicate(ctx, auth.userId, params.jobId, body.ofJobId),
  );

  registerRoute(app, ctx, routes.countersGet, ({ auth, query }) => getCounters(ctx, auth.userId, query));
}

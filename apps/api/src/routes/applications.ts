// Applications: create, list, get, draft, answers, handoff, manual report, skip/restore, reconcile, events, receipt.
// Placeholder: the slice that owns these endpoints mounts them here with registerRoute(app, ctx,
// routes.<id>, handler) from '../http/route'. Until then routes/index.ts answers them with 503 behind
// the usual guards, so the contract table is always fully mounted.
import type { AppContext } from '@jaa/core';
import type { FastifyInstance } from 'fastify';

export function registerApplicationsRoutes(_app: FastifyInstance, _ctx: AppContext): void {
  // Nothing yet.
}

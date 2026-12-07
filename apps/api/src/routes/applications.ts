// Applications: create, list, get, draft, answers, handoff, manual report, skip/restore, reconcile, events,
// receipt, outcome, background preparation and the guided queue.
import { routes } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import {
  afterDraftAnswer,
  answerDraftQuestion,
  createApplication,
  getApplication,
  getApplicationReceipt,
  getGuidedQueue,
  listApplicationEvents,
  listApplications,
  openHandoff,
  prepareApplicationsBatch,
  prepareDraft,
  reconcileManually,
  recordOutcome,
  reportManual,
  restoreApplication,
  skipApplication,
} from '@jaa/core';
import type { FastifyInstance } from 'fastify';

import { registerRoute } from '../http/route';

export function registerApplicationsRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerRoute(app, ctx, routes.applicationCreate, ({ auth, body }) =>
    createApplication(ctx, auth.userId, body),
  );
  registerRoute(app, ctx, routes.applicationList, ({ auth, query }) =>
    listApplications(ctx, auth.userId, query),
  );
  registerRoute(app, ctx, routes.applicationGet, ({ auth, params }) =>
    getApplication(ctx, auth.userId, params.applicationId),
  );

  registerRoute(app, ctx, routes.applicationPrepareDraft, ({ auth, params, body }) =>
    prepareDraft(ctx, auth.userId, params.applicationId, body),
  );
  registerRoute(app, ctx, routes.applicationAnswer, async ({ auth, params, body, request }) => {
    const detail = await answerDraftQuestion(
      ctx,
      auth.userId,
      params.applicationId,
      params.questionId,
      body,
      {
        requestId: request.id,
      },
    );
    // The answer is saved: the follow-up (send it with Auto apply on, use a saved answer in the other
    // waiting drafts) must not turn that into an error for the candidate.
    await afterDraftAnswer(ctx, auth.userId, detail, body.saveForReuse?.reusePermission === 'always').catch(
      (error: unknown) => {
        ctx.logger.warn('follow-up after an answer failed', {
          code: error instanceof Error ? error.name : 'unknown',
        });
      },
    );
    return detail;
  });

  registerRoute(app, ctx, routes.applicationHandoff, ({ auth, params }) =>
    openHandoff(ctx, auth.userId, params.applicationId),
  );
  registerRoute(app, ctx, routes.applicationManualReport, ({ auth, params }) =>
    reportManual(ctx, auth.userId, params.applicationId),
  );
  registerRoute(app, ctx, routes.applicationSkip, ({ auth, params }) =>
    skipApplication(ctx, auth.userId, params.applicationId),
  );
  registerRoute(app, ctx, routes.applicationRestore, ({ auth, params }) =>
    restoreApplication(ctx, auth.userId, params.applicationId),
  );
  registerRoute(app, ctx, routes.applicationReconcile, ({ auth, params, body }) =>
    reconcileManually(ctx, auth.userId, params.applicationId, body),
  );

  registerRoute(app, ctx, routes.applicationEvents, ({ auth, params, query }) =>
    listApplicationEvents(ctx, auth.userId, params.applicationId, query),
  );
  registerRoute(app, ctx, routes.applicationReceipt, ({ auth, params }) =>
    getApplicationReceipt(ctx, auth.userId, params.applicationId),
  );

  registerRoute(app, ctx, routes.applicationOutcome, ({ auth, params, body }) =>
    recordOutcome(ctx, auth.userId, params.applicationId, body),
  );
  registerRoute(app, ctx, routes.applicationsPrepareBatch, ({ auth, body }) =>
    prepareApplicationsBatch(ctx, auth.userId, body),
  );
  registerRoute(app, ctx, routes.guidedQueue, ({ auth }) => getGuidedQueue(ctx, auth.userId));
}

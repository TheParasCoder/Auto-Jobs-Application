// Preferences, answers and the questionnaire. No rules here: each route calls one @jaa/core service
// with the user id of the session.
import { routes } from '@jaa/contracts';
import {
  completeQuestionnaire,
  deleteAnswer,
  getPreferences,
  getQuestionnaire,
  listAnswers,
  putAnswer,
  putPreferences,
} from '@jaa/core';
import type { AppContext } from '@jaa/core';
import type { FastifyInstance } from 'fastify';

import { registerRoute } from '../http/route';

export function registerPreferencesRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerRoute(app, ctx, routes.preferencesGet, ({ auth }) => getPreferences(ctx, auth.userId));
  registerRoute(app, ctx, routes.preferencesPut, ({ auth, body, request }) =>
    putPreferences(ctx, auth.userId, body, { requestId: request.id }),
  );

  registerRoute(app, ctx, routes.answersList, ({ auth }) => listAnswers(ctx, auth.userId));
  registerRoute(app, ctx, routes.answerPut, ({ auth, body, request }) =>
    putAnswer(ctx, auth.userId, body, { requestId: request.id }),
  );
  registerRoute(app, ctx, routes.answerDelete, ({ auth, params, request }) =>
    deleteAnswer(ctx, auth.userId, params.answerId, { requestId: request.id }),
  );

  registerRoute(app, ctx, routes.questionnaireGet, ({ auth }) => getQuestionnaire(ctx, auth.userId));
  registerRoute(app, ctx, routes.questionnaireComplete, ({ auth, request }) =>
    completeQuestionnaire(ctx, auth.userId, { requestId: request.id }),
  );
}

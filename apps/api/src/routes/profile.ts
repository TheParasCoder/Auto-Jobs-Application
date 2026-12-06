// Profile: get, save draft, apply/dismiss a CV proposal, approve, kit, suggested titles.
import { routes } from '@jaa/contracts';
import {
  applyProfileProposal,
  approveProfile,
  dismissProfileProposal,
  getProfileKit,
  getProfileState,
  getSuggestedTitles,
  saveProfileDraft,
} from '@jaa/core';
import type { AppContext } from '@jaa/core';
import type { FastifyInstance } from 'fastify';

import { registerRoute } from '../http/route';

export function registerProfileRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerRoute(app, ctx, routes.profileGet, ({ auth }) => getProfileState(ctx, auth.userId));

  registerRoute(app, ctx, routes.profileSaveDraft, ({ auth, body }) =>
    saveProfileDraft(ctx, auth.userId, body),
  );

  registerRoute(app, ctx, routes.profileApplyProposal, ({ auth, params, body, request }) =>
    applyProfileProposal(ctx, auth.userId, params.extractionId, body, { requestId: request.id }),
  );

  registerRoute(app, ctx, routes.profileDismissProposal, ({ auth, params, request }) =>
    dismissProfileProposal(ctx, auth.userId, params.extractionId, { requestId: request.id }),
  );

  registerRoute(app, ctx, routes.profileApprove, ({ auth, body, request }) =>
    approveProfile(ctx, auth.userId, body, { requestId: request.id }),
  );

  registerRoute(app, ctx, routes.profileKit, ({ auth }) => getProfileKit(ctx, auth.userId));

  registerRoute(app, ctx, routes.profileSuggestedTitles, ({ auth }) => getSuggestedTitles(ctx, auth.userId));
}

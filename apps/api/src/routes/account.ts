// Policy and account: the effective policy the panel shows, the export download and account deletion.
import { routes } from '@jaa/contracts';
import { deleteAccount, exportAccount, getPolicy } from '@jaa/core';
import type { AppContext } from '@jaa/core';
import type { FastifyInstance } from 'fastify';

import { registerDownload, registerRoute } from '../http/route';

export function registerAccountRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerRoute(app, ctx, routes.policyGet, ({ auth }) => getPolicy(ctx, auth.userId));

  registerDownload(app, ctx, routes.accountExport, async ({ auth, request }) => {
    const file = await exportAccount(ctx, auth.userId, { requestId: request.id });
    return { json: file.document, filename: file.filename };
  });

  registerRoute(app, ctx, routes.accountDelete, ({ auth, body, request }) =>
    deleteAccount(ctx, auth.userId, { confirm: body.confirm, requestId: request.id }),
  );
}

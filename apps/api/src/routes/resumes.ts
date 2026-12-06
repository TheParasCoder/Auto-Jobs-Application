// Résumés: upload, list, get, extraction, select, reparse, delete, download. The session's user id is
// the only identity ever passed on; a CV of another user is `not_found`.
import { routes } from '@jaa/contracts';
import {
  deleteResume,
  getResume,
  getResumeExtraction,
  listResumes,
  openResumeDownload,
  reparseResume,
  selectResume,
  uploadResume,
} from '@jaa/core';
import type { AppContext } from '@jaa/core';
import type { FastifyInstance } from 'fastify';

import { registerDownload, registerRoute, registerUpload } from '../http/route';

export function registerResumesRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerUpload(app, ctx, routes.resumeUpload, ({ auth, file, request }) =>
    uploadResume(
      ctx,
      auth.userId,
      { filename: file.filename, declaredMime: file.declaredMime, bytes: file.bytes },
      { requestId: request.id },
    ),
  );

  registerRoute(app, ctx, routes.resumeList, ({ auth }) => listResumes(ctx, auth.userId));

  registerRoute(app, ctx, routes.resumeGet, ({ auth, params }) =>
    getResume(ctx, auth.userId, params.resumeId),
  );

  registerRoute(app, ctx, routes.resumeExtraction, ({ auth, params }) =>
    getResumeExtraction(ctx, auth.userId, params.resumeId),
  );

  registerRoute(app, ctx, routes.resumeSelect, ({ auth, params, request }) =>
    selectResume(ctx, auth.userId, params.resumeId, { requestId: request.id }),
  );

  registerRoute(app, ctx, routes.resumeReparse, ({ auth, params, request }) =>
    reparseResume(ctx, auth.userId, params.resumeId, { requestId: request.id }),
  );

  registerRoute(app, ctx, routes.resumeDelete, ({ auth, params, request }) =>
    deleteResume(ctx, auth.userId, params.resumeId, { requestId: request.id }),
  );

  registerDownload(app, ctx, routes.resumeDownload, ({ auth, params }) =>
    openResumeDownload(ctx, auth.userId, params.resumeId),
  );
}

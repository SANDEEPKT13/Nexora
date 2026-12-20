import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { editReportSchema } from './reports.service.js';
import { createReportsController } from './reports.controller.js';

export function createReportsRouter(config, aiClient) {
  const router = Router();
  const requireAuth = createAuthMiddleware(config);
  const controller = createReportsController(aiClient);

  router.use(requireAuth);

  router.post('/:roomId/reports/generate', controller.generate);
  router.get('/:roomId/reports', controller.list);
  router.get('/:roomId/reports/export/transcript', controller.exportTranscript);
  router.patch(
    '/:roomId/reports/:reportId',
    validateBody(editReportSchema),
    controller.edit
  );
  router.post('/:roomId/reports/:reportId/approve', controller.approve);
  router.post('/:roomId/reports/:reportId/publish', controller.publish);
  router.get('/:roomId/reports/:reportId/export/pdf', controller.exportPdf);

  return router;
}

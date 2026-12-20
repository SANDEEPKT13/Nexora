import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { enqueueJobSchema } from './jobs.service.js';
import { createJobsController } from './jobs.controller.js';

export function createJobsRouter(config, jobQueue, storage, aiClient) {
  const router = Router();
  const requireAuth = createAuthMiddleware(config);
  const controller = createJobsController(config, jobQueue, storage, aiClient);

  router.use(requireAuth);
  router.post('/', validateBody(enqueueJobSchema), controller.enqueue);
  router.get('/:jobId', controller.getStatus);
  router.get('/rooms/:roomId', controller.listForRoom);

  return router;
}

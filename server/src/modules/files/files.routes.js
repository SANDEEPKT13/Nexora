import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth.js';
import { createFilesController, createUploadMiddleware } from './files.controller.js';

/**
 * Room-scoped secure file sharing and resume routes mounted under /api/rooms.
 */
export function createFilesRouter(config, storage) {
  const router = Router();
  const requireAuth = createAuthMiddleware(config);
  const controller = createFilesController(config, storage);
  const uploadSingle = createUploadMiddleware(config);

  router.use(requireAuth);

  router.get('/:roomId/files', controller.list);
  router.post(
    '/:roomId/files',
    controller.guardMembership,
    uploadSingle,
    controller.uploadShared
  );
  router.post(
    '/:roomId/resume',
    controller.guardMembership,
    uploadSingle,
    controller.uploadResume
  );
  router.get('/:roomId/files/:fileId/download', controller.download);
  router.delete('/:roomId/files/:fileId', controller.remove);

  return router;
}

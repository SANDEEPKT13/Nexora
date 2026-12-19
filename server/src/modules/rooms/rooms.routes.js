import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import {
  createRoomSchema,
  joinRoomSchema,
  updatePreparationSchema,
} from './rooms.validation.js';
import { createRoomsController } from './rooms.controller.js';

export function createRoomsRouter(config) {
  const router = Router();
  const requireAuth = createAuthMiddleware(config);
  const controller = createRoomsController(config);

  // Every interview room route requires an authenticated user.
  router.use(requireAuth);

  router.post('/', validateBody(createRoomSchema), controller.create);
  router.get('/', controller.list);
  router.post('/join', validateBody(joinRoomSchema), controller.join);
  router.get('/:roomId', controller.getById);
  router.get('/:roomId/ice-servers', controller.getIceServers);
  router.get('/:roomId/messages', controller.listMessages);
  router.patch(
    '/:roomId/preparation',
    validateBody(updatePreparationSchema),
    controller.updatePreparation
  );
  router.post('/:roomId/end', controller.end);

  return router;
}

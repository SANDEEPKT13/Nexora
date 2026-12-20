import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth.js';
import { purgeRoomData } from './privacy.service.js';
import { roomChannelName } from '../../sockets/channels.js';

export function createPrivacyRouter(config, storage) {
  const router = Router();
  const requireAuth = createAuthMiddleware(config);

  router.use(requireAuth);

  // Authorized full deletion of sensitive interview data & queued jobs.
  router.delete('/:roomId/data', async (req, res, next) => {
    try {
      const result = await purgeRoomData({
        roomId: req.params.roomId,
        user: req.user,
        storage,
      });
      const io = req.app.locals.io;
      if (io) {
        io.to(roomChannelName(req.params.roomId)).emit('room:data-deleted', {
          roomId: req.params.roomId,
        });
      }
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

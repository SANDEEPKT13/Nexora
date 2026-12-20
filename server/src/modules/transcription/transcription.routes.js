import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { createAuthMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { consentDecisionSchema } from './transcription.service.js';
import {
  createAudioUploadMiddleware,
  createTranscriptionController,
} from './transcription.controller.js';

export function createTranscriptionRouter(config, aiClient) {
  const router = Router();
  const requireAuth = createAuthMiddleware(config);
  const controller = createTranscriptionController(config, aiClient);
  const handleAudio = createAudioUploadMiddleware(config);

  // Generous enough for ~5s chunks from both participants + retries, blocks floods.
  const audioChunkLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) =>
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many audio chunks uploaded. Slowing down.',
        },
      }),
  });

  router.use(requireAuth);

  router.get('/:roomId/consent', controller.getConsent);
  router.post(
    '/:roomId/consent',
    validateBody(consentDecisionSchema),
    controller.setConsent
  );
  router.post(
    '/:roomId/transcript/chunks',
    audioChunkLimiter,
    controller.guardMembership,
    handleAudio,
    controller.uploadChunk
  );
  router.get('/:roomId/transcript', controller.listTranscript);
  router.delete('/:roomId/transcript', controller.deleteTranscript);

  return router;
}

import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { createAuthMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import {
  evaluateAnswerSchema,
  overrideEvaluationSchema,
  updateFollowUpStatusSchema,
} from './evaluations.service.js';
import { createEvaluationsController } from './evaluations.controller.js';

export function createEvaluationsRouter(config, aiClient) {
  const router = Router();
  const requireAuth = createAuthMiddleware(config);
  const controller = createEvaluationsController(config, aiClient);

  const evalLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) =>
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many evaluation requests. Please wait a moment.',
        },
      }),
  });

  router.use(requireAuth);

  router.post(
    '/:roomId/evaluations',
    evalLimiter,
    validateBody(evaluateAnswerSchema),
    controller.evaluate
  );
  router.get('/:roomId/evaluations', controller.list);
  router.patch(
    '/:roomId/evaluations/:evaluationId/override',
    validateBody(overrideEvaluationSchema),
    controller.override
  );
  router.patch(
    '/:roomId/evaluations/:evaluationId/follow-ups/:followUpId',
    validateBody(updateFollowUpStatusSchema),
    controller.updateFollowUp
  );

  return router;
}

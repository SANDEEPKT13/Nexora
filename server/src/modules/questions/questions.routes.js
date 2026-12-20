import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import {
  aiPermissionSchema,
  generateQuestionsSchema,
  reorderQuestionsSchema,
  updateQuestionSchema,
} from './questions.validation.js';
import { createQuestionsController } from './questions.controller.js';

export function createQuestionsRouter(config, aiClient) {
  const router = Router();
  const requireAuth = createAuthMiddleware(config);
  const controller = createQuestionsController(aiClient);

  router.use(requireAuth);

  // Candidate-only explicit permission gate for external LLM resume analysis
  router.post(
    '/:roomId/ai-permission',
    validateBody(aiPermissionSchema),
    controller.setPermission
  );

  // Strictly interviewer-only question generation and management
  router.get('/:roomId/questions', controller.getLatest);
  router.post(
    '/:roomId/questions/generate',
    validateBody(generateQuestionsSchema),
    controller.generate
  );
  router.patch(
    '/:roomId/questions/reorder',
    validateBody(reorderQuestionsSchema),
    controller.reorder
  );
  router.patch(
    '/:roomId/questions/:questionId',
    validateBody(updateQuestionSchema),
    controller.updateQuestion
  );
  router.delete('/:roomId/questions/:questionId', controller.deleteQuestion);

  return router;
}

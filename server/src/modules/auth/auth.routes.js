import { Router } from 'express';
import { validateBody } from '../../middleware/validate.js';
import { createAuthMiddleware } from '../../middleware/auth.js';
import { createTrustedOriginMiddleware } from '../../middleware/csrf.js';
import { createAuthRateLimiters } from '../../middleware/rateLimit.js';
import { loginSchema, registerSchema } from './auth.validation.js';
import { createAuthController } from './auth.controller.js';

export function createAuthRouter(config) {
  const router = Router();
  const controller = createAuthController(config);
  const requireAuth = createAuthMiddleware(config);
  const requireTrustedOrigin = createTrustedOriginMiddleware(config);
  const { credentialLimiter, refreshLimiter } = createAuthRateLimiters(config);

  router.post(
    '/register',
    credentialLimiter,
    validateBody(registerSchema),
    controller.register
  );

  router.post(
    '/login',
    credentialLimiter,
    validateBody(loginSchema),
    controller.login
  );

  router.post(
    '/refresh',
    refreshLimiter,
    requireTrustedOrigin,
    controller.refresh
  );

  router.post(
    '/logout',
    refreshLimiter,
    requireTrustedOrigin,
    controller.logout
  );

  router.get('/me', requireAuth, controller.me);

  return router;
}

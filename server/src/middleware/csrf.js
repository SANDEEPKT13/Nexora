import { AppError } from '../utils/AppError.js';

/**
 * CSRF defense-in-depth for cookie-authenticated endpoints (`refresh`, `logout`).
 *
 * Works alongside SameSite=Lax and path-scoped HttpOnly cookies: if a browser
 * attaches an Origin (or Referer) header, it must match the explicit
 * CLIENT_ORIGINS allowlist. Non-browser CLI clients without Origin/Referer
 * remain testable via curl/automated tests.
 */
export function createTrustedOriginMiddleware(config) {
  return function requireTrustedOrigin(req, _res, next) {
    const originHeader = req.headers.origin;
    const refererHeader = req.headers.referer;

    if (originHeader) {
      const normalized = originHeader.replace(/\/+$/, '');
      if (!config.CLIENT_ORIGINS.includes(normalized)) {
        return next(
          new AppError(403, 'CSRF_FORBIDDEN', 'Cross-origin request rejected')
        );
      }
      return next();
    }

    if (refererHeader) {
      try {
        const refererOrigin = new URL(refererHeader).origin;
        if (!config.CLIENT_ORIGINS.includes(refererOrigin)) {
          return next(
            new AppError(403, 'CSRF_FORBIDDEN', 'Cross-origin request rejected')
          );
        }
      } catch {
        return next(
          new AppError(403, 'CSRF_FORBIDDEN', 'Invalid request referer')
        );
      }
    }

    return next();
  };
}

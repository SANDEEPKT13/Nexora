import { AppError } from '../utils/AppError.js';
import { verifyAccessToken } from '../utils/tokens.js';
import { User } from '../models/user.model.js';

/**
 * Protects REST routes by verifying the short-lived Bearer access JWT and
 * confirming the referenced user still exists in MongoDB.
 */
export function createAuthMiddleware(config) {
  return async function requireAuth(req, _res, next) {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      }

      const token = authHeader.slice('Bearer '.length).trim();
      if (!token) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      }

      let payload;
      try {
        payload = verifyAccessToken(token, config);
      } catch (err) {
        if (err?.name === 'TokenExpiredError') {
          // Distinct code tells the frontend Axios interceptor to attempt refresh.
          return next(new AppError(401, 'TOKEN_EXPIRED', 'Access token has expired'));
        }
        return next(new AppError(401, 'INVALID_TOKEN', 'Invalid authentication token'));
      }

      if (!payload?.sub) {
        return next(new AppError(401, 'INVALID_TOKEN', 'Invalid authentication token'));
      }

      const user = await User.findById(payload.sub);
      if (!user) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Account no longer exists'));
      }

      req.user = user;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

import { verifyAccessToken } from '../utils/tokens.js';
import { User } from '../models/user.model.js';

function createSocketError(code, message) {
  const err = new Error(message);
  err.data = { code, message };
  return err;
}

/**
 * Authenticates Socket.io handshakes using the same short-lived JWT access token
 * used by REST routes. Clients pass `{ auth: { token } }` when connecting.
 */
export function createSocketAuthMiddleware(config) {
  return async function authenticateSocket(socket, next) {
    try {
      const rawToken = socket.handshake.auth?.token;
      if (!rawToken || typeof rawToken !== 'string') {
        return next(createSocketError('UNAUTHORIZED', 'Authentication token required'));
      }

      const token = rawToken.startsWith('Bearer ')
        ? rawToken.slice('Bearer '.length).trim()
        : rawToken.trim();

      let payload;
      try {
        payload = verifyAccessToken(token, config);
      } catch (err) {
        if (err?.name === 'TokenExpiredError') {
          return next(createSocketError('TOKEN_EXPIRED', 'Access token has expired'));
        }
        return next(createSocketError('INVALID_TOKEN', 'Invalid authentication token'));
      }

      if (!payload?.sub) {
        return next(createSocketError('INVALID_TOKEN', 'Invalid authentication token'));
      }

      const user = await User.findById(payload.sub).select('name email').lean();
      if (!user) {
        return next(createSocketError('UNAUTHORIZED', 'Account no longer exists'));
      }

      socket.data.user = {
        id: String(user._id),
        name: user.name,
        email: user.email,
      };
      // Maps roomId -> verified per-room role for fast authorization checks on events.
      socket.data.roomRoles = new Map();
      return next();
    } catch {
      return next(createSocketError('INTERNAL_ERROR', 'Unable to authenticate socket'));
    }
  };
}

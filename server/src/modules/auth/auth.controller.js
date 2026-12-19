import {
  REFRESH_COOKIE_NAME,
  buildClearRefreshCookieOptions,
  buildRefreshCookieOptions,
} from '../../utils/tokens.js';
import {
  loginUser,
  registerUser,
  revokeRefreshSession,
  rotateRefreshSession,
} from './auth.service.js';

export function createAuthController(config) {
  const clearCookie = (res) => {
    res.clearCookie(REFRESH_COOKIE_NAME, buildClearRefreshCookieOptions(config));
  };

  const setRefreshCookie = (res, rawToken, expiresAt) => {
    res.cookie(
      REFRESH_COOKIE_NAME,
      rawToken,
      buildRefreshCookieOptions(config, expiresAt)
    );
  };

  return {
    async register(req, res, next) {
      try {
        const result = await registerUser(req.body, config);
        setRefreshCookie(res, result.refreshToken, result.refreshExpiresAt);

        return res.status(201).json({
          user: result.user,
          accessToken: result.accessToken,
        });
      } catch (err) {
        return next(err);
      }
    },

    async login(req, res, next) {
      try {
        const result = await loginUser(req.body, config);
        setRefreshCookie(res, result.refreshToken, result.refreshExpiresAt);

        return res.status(200).json({
          user: result.user,
          accessToken: result.accessToken,
        });
      } catch (err) {
        return next(err);
      }
    },

    async refresh(req, res, next) {
      try {
        const incomingToken = req.cookies?.[REFRESH_COOKIE_NAME];
        const result = await rotateRefreshSession(incomingToken, config);
        setRefreshCookie(res, result.refreshToken, result.refreshExpiresAt);

        return res.status(200).json({
          user: result.user,
          accessToken: result.accessToken,
        });
      } catch (err) {
        // Clear invalid/reused cookie so the browser stops retrying a dead session.
        clearCookie(res);
        return next(err);
      }
    },

    async logout(req, res, next) {
      try {
        const incomingToken = req.cookies?.[REFRESH_COOKIE_NAME];
        await revokeRefreshSession(incomingToken);
        clearCookie(res);

        return res.status(200).json({
          message: 'Logged out successfully',
        });
      } catch (err) {
        clearCookie(res);
        return next(err);
      }
    },

    async me(req, res) {
      return res.status(200).json({
        user: req.user.toJSON(),
      });
    },
  };
}

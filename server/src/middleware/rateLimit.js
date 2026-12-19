import { rateLimit } from 'express-rate-limit';

/**
 * Rate limiters protecting auth endpoints against credential stuffing and brute force.
 */
export function createAuthRateLimiters(config) {
  const buildHandler = (message) => (_req, res) => {
    res.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message,
      },
    });
  };

  // Strict limit on login & registration.
  const credentialLimiter = rateLimit({
    windowMs: config.AUTH_RATE_LIMIT_WINDOW_MS,
    max: config.AUTH_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    handler: buildHandler('Too many authentication attempts. Please try again later.'),
  });

  // Slightly higher limit on refresh to tolerate normal multi-tab reloads.
  const refreshLimiter = rateLimit({
    windowMs: config.AUTH_RATE_LIMIT_WINDOW_MS,
    max: Math.max(config.AUTH_RATE_LIMIT_MAX * 4, 60),
    standardHeaders: true,
    legacyHeaders: false,
    handler: buildHandler('Too many session refresh requests. Please try again later.'),
  });

  return { credentialLimiter, refreshLimiter };
}

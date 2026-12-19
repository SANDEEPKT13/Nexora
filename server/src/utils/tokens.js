import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

export const REFRESH_COOKIE_NAME = 'nexora_refresh_token';
export const JWT_ISSUER = 'nexora-server';
export const JWT_AUDIENCE = 'nexora-client';

/**
 * Signs a short-lived JWT access token identifying the user.
 * Intentionally excludes roles because roles are scoped per room (Module 3+).
 */
export function signAccessToken(userId, config) {
  return jwt.sign({ sub: String(userId) }, config.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    expiresIn: config.JWT_ACCESS_EXPIRES_IN,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
}

/**
 * Verifies an access JWT with explicit algorithm, issuer, and audience checks
 * to block algorithm-confusion and cross-service token replay attacks.
 */
export function verifyAccessToken(token, config) {
  return jwt.verify(token, config.JWT_ACCESS_SECRET, {
    algorithms: ['HS256'],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
}

/**
 * Generates an opaque, high-entropy random refresh token (never a JWT).
 * Only its SHA-256 hash is persisted in MongoDB so a database leak alone
 * cannot be replayed to mint active sessions.
 */
export function generateOpaqueRefreshToken() {
  return crypto.randomBytes(48).toString('base64url');
}

export function hashToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateTokenFamilyId() {
  return crypto.randomUUID();
}

export function getRefreshExpiryDate(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

/**
 * Cookie options scoped tightly to `/api/auth` so browsers only transmit
 * the refresh token to authentication endpoints.
 */
export function buildRefreshCookieOptions(config, expiresAt) {
  return {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: config.COOKIE_SAME_SITE,
    path: '/api/auth',
    expires: expiresAt,
  };
}

export function buildClearRefreshCookieOptions(config) {
  return {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: config.COOKIE_SAME_SITE,
    path: '/api/auth',
  };
}

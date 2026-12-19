import bcrypt from 'bcrypt';
import { User } from '../../models/user.model.js';
import { RefreshToken } from '../../models/refreshToken.model.js';
import { AppError } from '../../utils/AppError.js';
import {
  generateOpaqueRefreshToken,
  generateTokenFamilyId,
  getRefreshExpiryDate,
  hashToken,
  signAccessToken,
} from '../../utils/tokens.js';

/**
 * Persists a newly hashed refresh token inside a session family and returns
 * the raw opaque token (sent ONLY once to the client in an HttpOnly cookie).
 */
async function createRefreshSession(userId, config, familyId = generateTokenFamilyId()) {
  const rawRefreshToken = generateOpaqueRefreshToken();
  const tokenHash = hashToken(rawRefreshToken);
  const expiresAt = getRefreshExpiryDate(config.REFRESH_TOKEN_EXPIRES_DAYS);

  const tokenRecord = await RefreshToken.create({
    userId,
    tokenHash,
    familyId,
    expiresAt,
  });

  return { rawRefreshToken, expiresAt, tokenRecord };
}

export async function registerUser({ name, email, password }, config) {
  const existing = await User.findOne({ email }).lean();
  if (existing) {
    throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists');
  }

  const passwordHash = await bcrypt.hash(password, config.BCRYPT_SALT_ROUNDS);

  let user;
  try {
    user = await User.create({ name, email, passwordHash });
  } catch (err) {
    // Handle race condition where two identical registrations pass the pre-check simultaneously.
    if (err?.code === 11000) {
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists');
    }
    throw err;
  }

  const accessToken = signAccessToken(user._id, config);
  const { rawRefreshToken, expiresAt } = await createRefreshSession(user._id, config);

  return {
    user: user.toJSON(),
    accessToken,
    refreshToken: rawRefreshToken,
    refreshExpiresAt: expiresAt,
  };
}

export async function loginUser({ email, password }, config) {
  // Explicitly select passwordHash because the schema hides it by default.
  const user = await User.findOne({ email }).select('+passwordHash');

  // Return the same error message for unknown email and wrong password to limit account enumeration.
  if (!user) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const isMatch = await bcrypt.compare(password, user.passwordHash);
  if (!isMatch) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const accessToken = signAccessToken(user._id, config);
  const { rawRefreshToken, expiresAt } = await createRefreshSession(user._id, config);

  return {
    user: user.toJSON(),
    accessToken,
    refreshToken: rawRefreshToken,
    refreshExpiresAt: expiresAt,
  };
}

/**
 * Validates the presented refresh token, rotates it atomically, and enforces
 * reuse detection across the entire token family.
 */
export async function rotateRefreshSession(rawRefreshToken, config) {
  if (!rawRefreshToken) {
    throw new AppError(401, 'REFRESH_MISSING', 'Refresh token is missing');
  }

  const tokenHash = hashToken(rawRefreshToken);
  const existing = await RefreshToken.findOne({ tokenHash });

  if (!existing) {
    throw new AppError(401, 'REFRESH_INVALID', 'Invalid refresh session');
  }

  // Reuse detection: presenting an already-revoked token revokes the whole family.
  if (existing.revokedAt) {
    await RefreshToken.updateMany(
      { familyId: existing.familyId, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    );
    throw new AppError(
      401,
      'REFRESH_TOKEN_REUSED',
      'Session invalidated due to refresh token reuse. Please sign in again.'
    );
  }

  if (existing.expiresAt.getTime() <= Date.now()) {
    existing.revokedAt = new Date();
    await existing.save();
    throw new AppError(401, 'REFRESH_EXPIRED', 'Session expired. Please sign in again.');
  }

  // Atomically mark old token revoked so concurrent refresh requests cannot both succeed.
  const revokedRecord = await RefreshToken.findOneAndUpdate(
    { _id: existing._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
    { returnDocument: 'after' }
  );

  if (!revokedRecord) {
    await RefreshToken.updateMany(
      { familyId: existing.familyId, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    );
    throw new AppError(
      401,
      'REFRESH_TOKEN_REUSED',
      'Session invalidated due to concurrent refresh reuse. Please sign in again.'
    );
  }

  const user = await User.findById(existing.userId);
  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Account no longer exists');
  }

  const { rawRefreshToken: nextRefreshToken, expiresAt, tokenRecord } =
    await createRefreshSession(user._id, config, existing.familyId);

  revokedRecord.replacedByTokenId = tokenRecord._id;
  await revokedRecord.save();

  const accessToken = signAccessToken(user._id, config);

  return {
    user: user.toJSON(),
    accessToken,
    refreshToken: nextRefreshToken,
    refreshExpiresAt: expiresAt,
  };
}

/**
 * Revokes the entire session family for the presented refresh token on logout.
 * Succeeds idempotently even if no cookie or an already-expired token was sent.
 */
export async function revokeRefreshSession(rawRefreshToken) {
  if (!rawRefreshToken) return;

  const tokenHash = hashToken(rawRefreshToken);
  const existing = await RefreshToken.findOne({ tokenHash });
  if (!existing) return;

  await RefreshToken.updateMany(
    { familyId: existing.familyId, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
}

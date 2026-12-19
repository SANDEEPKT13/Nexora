import crypto from 'node:crypto';

/**
 * Builds WebRTC ICE server configuration dynamically for an authenticated room member.
 *
 * Security design:
 * - Permanent TURN credentials or shared secrets are NEVER bundled into client code.
 * - When TURN_SHARED_SECRET is configured (e.g., coturn `--use-auth-secret`), this
 *   mints short-lived HMAC-SHA1 credentials scoped to `userId` and expiring after
 *   TURN_CREDENTIAL_TTL_SECONDS.
 */
export function buildIceServers(config, userId) {
  const iceServers = [];

  if (config.STUN_URLS?.length > 0) {
    iceServers.push({ urls: [...config.STUN_URLS] });
  }

  let hasTurn = false;
  let expiresAt = null;

  if (config.TURN_URLS?.length > 0) {
    if (config.TURN_SHARED_SECRET) {
      const expiryUnix =
        Math.floor(Date.now() / 1000) + config.TURN_CREDENTIAL_TTL_SECONDS;
      const username = `${expiryUnix}:${String(userId)}`;
      const credential = crypto
        .createHmac('sha1', config.TURN_SHARED_SECRET)
        .update(username)
        .digest('base64');

      iceServers.push({
        urls: [...config.TURN_URLS],
        username,
        credential,
      });
      hasTurn = true;
      expiresAt = new Date(expiryUnix * 1000).toISOString();
    } else if (config.TURN_USERNAME && config.TURN_CREDENTIAL) {
      iceServers.push({
        urls: [...config.TURN_URLS],
        username: config.TURN_USERNAME,
        credential: config.TURN_CREDENTIAL,
      });
      hasTurn = true;
    }
  }

  return {
    iceServers,
    hasTurn,
    ttlSeconds: hasTurn ? config.TURN_CREDENTIAL_TTL_SECONDS : null,
    expiresAt,
  };
}

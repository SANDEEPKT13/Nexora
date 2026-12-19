/**
 * Lightweight per-socket sliding-window rate limiter for Socket.io events.
 * Prevents chat flooding and abusive typing/join event bursts without Redis.
 */
export function createSocketRateLimiter() {
  const buckets = new Map();

  function allow(key, { maxEvents, windowMs }) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= maxEvents) {
      buckets.set(key, timestamps);
      return false;
    }

    timestamps.push(now);
    buckets.set(key, timestamps);
    return true;
  }

  function clearPrefix(prefix) {
    for (const key of buckets.keys()) {
      if (key.startsWith(prefix)) {
        buckets.delete(key);
      }
    }
  }

  return { allow, clearPrefix };
}

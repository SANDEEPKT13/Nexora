import { Queue } from 'bullmq';
import { logger } from '../../utils/logger.js';

export const AI_QUEUE_NAME = 'nexora-ai-jobs';

const FORBIDDEN_REDIS_KEYS = new Set([
  'resumetext',
  'extractedtext',
  'transcript',
  'audio',
  'buffer',
  'rawfile',
  'content',
  'notes',
  'jobdescription',
]);

/**
 * Guard invariant: Redis payloads MUST contain ONLY compact reference IDs.
 * Raw resumes, transcripts, notes, and audio bytes never enter Redis.
 */
export function assertSafeJobPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Job payload must be a plain object of IDs');
  }
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_REDIS_KEYS.has(key.toLowerCase())) {
      throw new Error(
        `Forbidden sensitive field "${key}" in Redis job payload; pass MongoDB reference IDs instead.`
      );
    }
  }
}

export function parseRedisConnection(redisUrl) {
  const parsed = new URL(redisUrl || 'redis://127.0.0.1:6379');
  return {
    host: parsed.hostname || '127.0.0.1',
    port: Number(parsed.port || 6379),
    ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
    maxRetriesPerRequest: null,
  };
}

/**
 * Creates a BullMQ queue wrapper that degrades gracefully when Redis is disabled or unreachable.
 */
export function createJobQueue(config) {
  if (!config.REDIS_ENABLED) {
    return {
      enabled: false,
      async isAvailable() {
        return false;
      },
      async enqueue() {
        return { queued: false, reason: 'REDIS_DISABLED' };
      },
      async close() {},
    };
  }

  let queue = null;
  let healthy = false;

  try {
    queue = new Queue(AI_QUEUE_NAME, {
      connection: parseRedisConnection(config.REDIS_URL),
      defaultJobOptions: {
        attempts: config.JOB_MAX_ATTEMPTS || 3,
        backoff: {
          type: 'exponential',
          delay: config.JOB_BACKOFF_MS || 2000,
        },
        removeOnComplete: { age: 24 * 3600, count: 500 },
        removeOnFail: { age: 7 * 24 * 3600, count: 500 },
      },
    });
    queue.on('error', (err) => {
      healthy = false;
      logger.warn('bullmq_queue_error', { event: 'redis_error', error: err?.message });
    });
    healthy = true;
  } catch (err) {
    logger.warn('bullmq_init_failed', { event: 'redis_init_failed', error: err?.message });
    healthy = false;
  }

  return {
    enabled: Boolean(queue),
    async isAvailable() {
      if (!queue) return false;
      try {
        await queue.getJobCounts('wait');
        healthy = true;
        return true;
      } catch {
        healthy = false;
        return false;
      }
    },
    async enqueue({ jobId, type, payload }) {
      assertSafeJobPayload(payload);
      if (!queue || !healthy) {
        return { queued: false, reason: 'REDIS_UNAVAILABLE' };
      }
      try {
        await queue.add(type, payload, {
          jobId,
          attempts: config.JOB_MAX_ATTEMPTS || 3,
          backoff: { type: 'exponential', delay: config.JOB_BACKOFF_MS || 2000 },
        });
        return { queued: true, jobId };
      } catch (err) {
        logger.warn('bullmq_enqueue_failed', { event: 'enqueue_failed', jobId, error: err?.message });
        return { queued: false, reason: 'REDIS_ENQUEUE_FAILED' };
      }
    },
    async close() {
      if (queue) {
        await queue.close().catch(() => {});
      }
    },
  };
}

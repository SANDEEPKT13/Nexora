import { Worker } from 'bullmq';
import { env } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { createStorageService } from './services/storage/index.js';
import { createAiClient } from './services/aiClient/index.js';
import { AI_QUEUE_NAME, parseRedisConnection } from './services/jobs/queue.js';
import { processAiJob } from './services/jobs/processors.js';
import { logger } from './utils/logger.js';

/**
 * Standalone BullMQ worker process (`npm run worker`) — Module 11C.
 *
 * Isolates long-running resume parsing, question generation, and final report
 * generation away from the Express event loop so real-time WebRTC signaling and
 * Socket.io chat stay responsive even during heavy AI workloads.
 */
async function startWorker() {
  if (!env.REDIS_ENABLED) {
    logger.warn('worker_redis_disabled', {
      event: 'worker_exit',
      hint: 'Set REDIS_ENABLED=true and start Redis before running npm run worker.',
    });
    process.exit(0);
  }

  await connectDatabase(env.MONGODB_URI);
  const storage = createStorageService(env);
  const aiClient = createAiClient(env);

  const worker = new Worker(
    AI_QUEUE_NAME,
    async (job) => {
      return processAiJob(job.data, { config: env, storage, aiClient });
    },
    {
      connection: parseRedisConnection(env.REDIS_URL),
      concurrency: env.JOB_CONCURRENCY,
      lockDuration: env.JOB_TIMEOUT_MS,
      stalledInterval: 30000,
      maxStalledCount: 2,
    }
  );

  worker.on('completed', (job) => {
    logger.info('worker_job_completed', { event: 'worker_completed', jobId: job.id, type: job.name });
  });

  worker.on('failed', (job, err) => {
    logger.warn('worker_job_failed', {
      event: 'worker_failed',
      jobId: job?.id,
      type: job?.name,
      attemptsMade: job?.attemptsMade,
      error: err?.message,
    });
  });

  worker.on('stalled', (jobId) => {
    logger.warn('worker_job_stalled', { event: 'worker_stalled', jobId });
  });

  logger.info('worker_started', {
    event: 'worker_ready',
    queue: AI_QUEUE_NAME,
    concurrency: env.JOB_CONCURRENCY,
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('worker_shutting_down', { event: 'worker_shutdown', signal });
    await worker.close();
    await disconnectDatabase();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startWorker().catch((err) => {
  logger.error('worker_fatal', { event: 'worker_fatal', error: err?.message });
  process.exit(1);
});

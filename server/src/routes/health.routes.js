import { Router } from 'express';
import { getDatabaseStatus } from '../config/db.js';

/**
 * Health check router reporting both Express process liveness and MongoDB status.
 * Returns HTTP 200 when healthy and 503 when the database is disconnected so
 * load balancers and the frontend can detect degraded state accurately.
 */
export function createHealthRouter({ nodeEnv }) {
  const router = Router();

  router.get('/', (_req, res) => {
    const database = getDatabaseStatus();
    const isHealthy = database.connected;

    res.status(isHealthy ? 200 : 503).json({
      status: isHealthy ? 'ok' : 'degraded',
      service: 'nexora-server',
      environment: nodeEnv,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      database,
    });
  });

  return router;
}

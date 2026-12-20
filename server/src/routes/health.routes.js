import crypto from 'node:crypto';
import { Router } from 'express';
import { getDatabaseStatus } from '../config/db.js';
import { getMetricsSnapshot } from '../utils/metrics.js';

function constantTimeMatch(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Health, readiness, and internal-auth-protected metrics router.
 */
export function createHealthRouter({ nodeEnv, internalServiceSecret = '' }) {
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

  router.get('/ready', (_req, res) => {
    const database = getDatabaseStatus();
    const ready = database.connected;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      service: 'nexora-server',
      checks: {
        database_connected: database.connected,
        internal_auth_configured: internalServiceSecret.length >= 16,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // Protected operational metrics endpoint (never exposed publicly without internal token).
  router.get('/metrics', (req, res) => {
    const provided = req.headers['x-internal-service-token'];
    if (!internalServiceSecret || !constantTimeMatch(provided, internalServiceSecret)) {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Valid internal service token required for metrics.',
        },
      });
    }
    return res.status(200).json(getMetricsSnapshot({ io: req.app.locals.io }));
  });

  return router;
}

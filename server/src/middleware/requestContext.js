import crypto from 'node:crypto';
import { logger, runWithRequestContext } from '../utils/logger.js';
import { recordHttpRequest } from '../utils/metrics.js';

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,100}$/;

/**
 * Generates or preserves `X-Request-Id`, propagates it via AsyncLocalStorage to
 * outgoing FastAPI calls, emits metadata-only JSON access logs, and records metrics.
 */
export function requestContextMiddleware(req, res, next) {
  const incomingId = String(req.headers['x-request-id'] || '').trim();
  const requestId = REQUEST_ID_RE.test(incomingId) ? incomingId : `req-${crypto.randomUUID()}`;
  const startedAt = process.hrtime.bigint();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  runWithRequestContext({ requestId }, () => {
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      const routePath = req.route?.path
        ? `${req.baseUrl || ''}${req.route.path}`
        : (req.originalUrl || req.url || '/').split('?')[0];

      recordHttpRequest({
        method: req.method,
        routePath,
        statusCode: res.statusCode,
        durationMs,
      });

      if (process.env.NODE_ENV !== 'test') {
        logger.info('http_request', {
          event: 'http_request',
          method: req.method,
          path: routePath,
          statusCode: res.statusCode,
          durationMs: Math.round(durationMs * 10) / 10,
        });
      }
    });

    next();
  });
}

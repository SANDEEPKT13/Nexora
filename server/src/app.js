import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { createHealthRouter } from './routes/health.routes.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createRoomsRouter } from './modules/rooms/rooms.routes.js';
import { createFilesRouter } from './modules/files/files.routes.js';
import { createQuestionsRouter } from './modules/questions/questions.routes.js';
import { createTranscriptionRouter } from './modules/transcription/transcription.routes.js';
import { createEvaluationsRouter } from './modules/evaluations/evaluations.routes.js';
import { createReportsRouter } from './modules/reports/reports.routes.js';
import { createJobsRouter } from './modules/jobs/jobs.routes.js';
import { createPrivacyRouter } from './modules/privacy/privacy.routes.js';
import { sanitizeNoSqlInput } from './middleware/sanitizeInput.js';
import { createStorageService } from './services/storage/index.js';
import { createAiClient } from './services/aiClient/index.js';
import { createJobQueue } from './services/jobs/queue.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestContextMiddleware } from './middleware/requestContext.js';

/**
 * Builds and returns the configured Express application without binding a port.
 * Separating app creation (app.js) from startup (server.js) makes automated tests
 * simpler and prevents duplicate listeners.
 */
export function createApp(config, { storage, aiClient, jobQueue } = {}) {
  const app = express();
  const storageService = storage || createStorageService(config);
  const aiServiceClient = aiClient || createAiClient(config);
  const queueService = jobQueue || createJobQueue(config);
  app.locals.jobQueue = queueService;

  // Baseline HTTP security headers (X-Content-Type-Options, frameguard, etc.).
  app.use(helmet());
  // Module 11B: correlation IDs, metadata-only JSON access logs, HTTP metrics.
  app.use(requestContextMiddleware);

  // Enforce explicit CORS allowlist so browsers can send credentials later (Module 2).
  app.use(
    cors({
      origin(origin, callback) {
        // Allow non-browser requests (curl, health checks, server-to-server) with no Origin header.
        if (!origin) return callback(null, true);
        if (config.CLIENT_ORIGINS.includes(origin)) return callback(null, true);

        const err = new Error(`Origin ${origin} is not allowed by CORS`);
        err.statusCode = 403;
        err.code = 'CORS_FORBIDDEN';
        return callback(err);
      },
      credentials: true,
    })
  );

  // Guard JSON parsing with a strict payload ceiling to avoid memory abuse.
  app.use(express.json({ limit: '1mb' }));
  // Defense-in-depth NoSQL operator-injection sanitization.
  app.use(sanitizeNoSqlInput);
  // Parse HttpOnly refresh cookies for auth endpoints.
  app.use(cookieParser());

  app.use(
    '/api/health',
    createHealthRouter({
      nodeEnv: config.NODE_ENV,
      internalServiceSecret: config.INTERNAL_SERVICE_SECRET || '',
    })
  );
  app.use('/api/auth', createAuthRouter(config));
  app.use('/api/rooms', createRoomsRouter(config));
  app.use('/api/rooms', createFilesRouter(config, storageService, aiServiceClient));
  app.use('/api/rooms', createQuestionsRouter(config, aiServiceClient));
  app.use('/api/rooms', createTranscriptionRouter(config, aiServiceClient));
  app.use('/api/rooms', createEvaluationsRouter(config, aiServiceClient));
  app.use('/api/rooms', createReportsRouter(config, aiServiceClient));
  app.use('/api/rooms', createPrivacyRouter(config, storageService));
  app.use('/api/jobs', createJobsRouter(config, queueService, storageService, aiServiceClient));

  app.use(notFoundHandler);
  app.use(createErrorHandler({ isProduction: config.isProduction }));

  return app;
}

import http from 'node:http';
import { env } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { createApp } from './app.js';
import { createSocketServer } from './sockets/index.js';

/**
 * Application entrypoint: validates config (on import), connects MongoDB,
 * attaches Socket.io to the shared HTTP server, and wires graceful shutdown.
 */
async function startServer() {
  const app = createApp(env);
  const httpServer = http.createServer(app);
  const io = createSocketServer(httpServer, env);

  // Expose io on app.locals so REST controllers (join/end) can broadcast room events.
  app.locals.io = io;

  try {
    await connectDatabase(env.MONGODB_URI);
  } catch (err) {
    // Fail clearly in production; in local development, keep the server up so
    // /api/health reports "degraded" / "disconnected" until MongoDB is started.
    console.error('[startup] Failed to connect to MongoDB:', err.message);
    if (env.isProduction) {
      process.exit(1);
    }
    console.warn(
      '[startup] Continuing in non-production mode; /api/health will return 503 until MongoDB is reachable.'
    );
  }

  httpServer.listen(env.PORT, () => {
    console.log(
      `[server] NEXORA API + Socket.io listening on http://localhost:${env.PORT} (${env.NODE_ENV})`
    );
  });

  // Cleanly stop accepting new requests/sockets and close DB connections on exit signals.
  let isShuttingDown = false;
  const shutdown = async (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[server] Received ${signal}, shutting down gracefully...`);

    io.close();
    if (app.locals.jobQueue) {
      app.locals.jobQueue.close().catch(() => {});
    }
    httpServer.close(async () => {
      try {
        await disconnectDatabase();
        process.exit(0);
      } catch (err) {
        console.error('[server] Error during shutdown:', err.message);
        process.exit(1);
      }
    });

    setTimeout(() => {
      console.error('[server] Forced shutdown after timeout');
      process.exit(1);
    }, 10000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('[startup] Fatal startup error:', err.message);
  process.exit(1);
});

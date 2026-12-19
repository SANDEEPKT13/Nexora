import { env } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { createApp } from './app.js';

/**
 * Application entrypoint: validates config (on import), connects MongoDB,
 * starts the HTTP listener, and wires graceful shutdown hooks.
 */
async function startServer() {
  const app = createApp(env);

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

  const server = app.listen(env.PORT, () => {
    console.log(
      `[server] NEXORA API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`
    );
  });

  // Cleanly stop accepting new requests and close DB connections on exit signals.
  let isShuttingDown = false;
  const shutdown = async (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[server] Received ${signal}, shutting down gracefully...`);

    server.close(async () => {
      try {
        await disconnectDatabase();
        process.exit(0);
      } catch (err) {
        console.error('[server] Error during shutdown:', err.message);
        process.exit(1);
      }
    });

    // Force exit if connections hang past timeout.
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

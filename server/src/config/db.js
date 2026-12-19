import mongoose from 'mongoose';

// Maps Mongoose numeric readyState values to readable status strings.
const READY_STATE_LABELS = Object.freeze({
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
});

/**
 * Connects to MongoDB using Mongoose with explicit selection timeout so
 * unreachable databases fail predictably instead of hanging startup forever.
 */
export async function connectDatabase(mongoUri) {
  // Attach lifecycle listeners once to keep logs informative without leaking handlers.
  mongoose.connection.on('error', (err) => {
    console.error('[db] MongoDB connection error:', err.message);
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('[db] MongoDB disconnected');
  });

  await mongoose.connect(mongoUri, {
    serverSelectionTimeoutMS: 5000,
  });

  console.log('[db] MongoDB connected');
}

/**
 * Closes the active Mongoose connection cleanly during graceful shutdown.
 */
export async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
    console.log('[db] MongoDB connection closed');
  }
}

/**
 * Returns a non-sensitive snapshot of the current database connection status
 * for health checks. Never exposes connection strings or credentials.
 */
export function getDatabaseStatus() {
  const readyState = mongoose.connection.readyState;
  const state = READY_STATE_LABELS[readyState] ?? 'unknown';

  return {
    connected: readyState === 1,
    state,
  };
}

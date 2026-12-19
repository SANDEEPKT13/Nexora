/**
 * Returns a consistent JSON 404 payload for unmatched routes.
 */
export function notFoundHandler(req, res) {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route not found: ${req.method} ${req.originalUrl}`,
    },
  });
}

/**
 * Creates the centralized Express error-handling middleware.
 * Stack traces are intentionally omitted outside development/test modes
 * so internal file paths and implementation details are never leaked to clients.
 */
export function createErrorHandler({ isProduction }) {
  // Express identifies error middleware by its 4-parameter signature.
  // eslint-disable-next-line no-unused-vars
  return function errorHandler(err, req, res, _next) {
    // Handle malformed JSON request bodies sent by clients gracefully.
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Request body contains invalid JSON',
        },
      });
    }

    const statusCode =
      Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;

    const code = err?.code || (statusCode === 500 ? 'INTERNAL_SERVER_ERROR' : 'REQUEST_ERROR');
    const message =
      statusCode === 500 && isProduction
        ? 'An unexpected error occurred'
        : err?.message || 'An unexpected error occurred';

    if (statusCode >= 500) {
      console.error('[error]', err);
    }

    return res.status(statusCode).json({
      error: {
        code,
        message,
        ...(err?.details ? { details: err.details } : {}),
        ...(!isProduction && statusCode === 500 && err?.stack ? { stack: err.stack } : {}),
      },
    });
  };
}

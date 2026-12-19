import { AppError } from '../utils/AppError.js';

/**
 * Validates `req.body` against a Zod schema and replaces `req.body` with the
 * parsed, stripped output so unexpected fields cannot slip into services.
 */
export function validateBody(schema) {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body);

    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        message: issue.message,
      }));
      return next(
        new AppError(400, 'VALIDATION_ERROR', 'Invalid request data', details)
      );
    }

    req.body = result.data;
    return next();
  };
}

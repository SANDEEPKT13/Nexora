/**
 * Operational application error carrying an HTTP status code and stable error code.
 * Handled uniformly by the centralized Express errorHandler middleware.
 */
export class AppError extends Error {
  constructor(statusCode, code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

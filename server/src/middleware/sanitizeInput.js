/**
 * Defense-in-depth MongoDB operator-injection sanitizer (Module 11D).
 *
 * Strips object keys starting with `$` or containing `.` from JSON bodies and
 * query parameters so NoSQL query operators like `{$ne: null}` can never slip
 * into Mongoose filter predicates even if a future route omits strict Zod parsing.
 */
function stripDangerousKeys(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      value[i] = stripDangerousKeys(value[i], depth + 1);
    }
    return value;
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.')) {
      delete value[key];
    } else {
      value[key] = stripDangerousKeys(value[key], depth + 1);
    }
  }
  return value;
}

export function sanitizeNoSqlInput(req, _res, next) {
  if (req.body && typeof req.body === 'object') {
    stripDangerousKeys(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    stripDangerousKeys(req.query);
  }
  next();
}

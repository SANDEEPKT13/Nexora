import { AsyncLocalStorage } from 'node:async_hooks';

const requestContextStorage = new AsyncLocalStorage();

const REDACTED_KEYS = new Set([
  'password',
  'passwordhash',
  'authorization',
  'cookie',
  'set-cookie',
  'secret',
  'token',
  'accesstoken',
  'refreshtoken',
  'internal_service_secret',
  'jwt_access_secret',
  'transcript',
  'resumetext',
  'extractedtext',
  'notes',
  'prompt',
]);

function sanitizeValue(value, depth = 0) {
  if (depth > 3) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeValue(item, depth + 1));

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (REDACTED_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeValue(v, depth + 1);
    }
  }
  return out;
}

export function runWithRequestContext(context, fn) {
  return requestContextStorage.run(context, fn);
}

export function getRequestId() {
  return requestContextStorage.getStore()?.requestId || null;
}

function writeLog(level, message, meta = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    service: 'nexora-server',
    message,
    ...(getRequestId() ? { requestId: getRequestId() } : {}),
    ...sanitizeValue(meta),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug: (message, meta) => writeLog('debug', message, meta),
  info: (message, meta) => writeLog('info', message, meta),
  warn: (message, meta) => writeLog('warn', message, meta),
  error: (message, meta) => writeLog('error', message, meta),
};

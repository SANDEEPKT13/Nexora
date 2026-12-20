import 'dotenv/config';
import { z } from 'zod';

const PLACEHOLDER_SECRET_MARKERS = ['replace-with', 'changeme', 'your-secret'];

/**
 * Schema for all required and optional server environment variables.
 * Validating once at startup prevents silent `undefined` or weak-secret bugs.
 */
const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce
      .number()
      .int()
      .min(1, 'PORT must be between 1 and 65535')
      .max(65535, 'PORT must be between 1 and 65535')
      .default(5000),
    // Explicit allowlist origin(s), comma-separated. Never use '*' with credentials.
    CLIENT_ORIGIN: z
      .string()
      .min(1, 'CLIENT_ORIGIN is required')
      .refine(
        (value) =>
          value
            .split(',')
            .map((origin) => origin.trim())
            .every((origin) => {
              if (origin === '*') return false;
              try {
                const parsed = new URL(origin);
                return parsed.protocol === 'http:' || parsed.protocol === 'https:';
              } catch {
                return false;
              }
            }),
        'CLIENT_ORIGIN must contain one or more valid http(s) URLs and cannot be "*"'
      ),
    MONGODB_URI: z
      .string()
      .min(1, 'MONGODB_URI is required')
      .refine(
        (value) =>
          value.startsWith('mongodb://') || value.startsWith('mongodb+srv://'),
        'MONGODB_URI must start with "mongodb://" or "mongodb+srv://"'
      ),
    AI_SERVICE_BASE_URL: z
      .string()
      .url('AI_SERVICE_BASE_URL must be a valid URL')
      .refine(
        (value) => value.startsWith('http://') || value.startsWith('https://'),
        'AI_SERVICE_BASE_URL must use http:// or https://'
      )
      .default('http://127.0.0.1:8000'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

    // Module 2 — JWT & cookie session configuration
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters long'),
    JWT_ACCESS_EXPIRES_IN: z
      .string()
      .regex(
        /^\d+[smhd]$/,
        'JWT_ACCESS_EXPIRES_IN must be a duration like "15m", "900s", or "1h"'
      )
      .default('15m'),
    REFRESH_TOKEN_EXPIRES_DAYS: z.coerce
      .number()
      .int()
      .min(1, 'REFRESH_TOKEN_EXPIRES_DAYS must be between 1 and 90')
      .max(90, 'REFRESH_TOKEN_EXPIRES_DAYS must be between 1 and 90')
      .default(7),
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .optional(),
    COOKIE_SAME_SITE: z
      .enum(['lax', 'strict', 'none'])
      .default('lax'),
    BCRYPT_SALT_ROUNDS: z.coerce
      .number()
      .int()
      .min(4, 'BCRYPT_SALT_ROUNDS must be between 4 and 15')
      .max(15, 'BCRYPT_SALT_ROUNDS must be between 4 and 15')
      .default(12),
    AUTH_RATE_LIMIT_MAX: z.coerce
      .number()
      .int()
      .min(1)
      .max(10000)
      .default(15),
    AUTH_RATE_LIMIT_WINDOW_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .default(15 * 60 * 1000),

    // Module 4 — WebRTC STUN/TURN configuration (served strictly to room members via API)
    STUN_URLS: z
      .string()
      .default('stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302'),
    TURN_URLS: z.string().optional().default(''),
    // Preferred: shared secret for short-lived HMAC-SHA1 TURN REST credentials (coturn).
    TURN_SHARED_SECRET: z.string().optional().default(''),
    TURN_CREDENTIAL_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(86400)
      .default(3600),
    // Optional fallback for managed TURN providers that issue static credentials.
    // Still kept strictly server-side behind auth; never placed in client/.env.
    TURN_USERNAME: z.string().optional().default(''),
    TURN_CREDENTIAL: z.string().optional().default(''),

    // Module 5 / 11D — File storage (local for dev, private S3-compatible for prod)
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    LOCAL_UPLOAD_DIR: z.string().min(1).default('./uploads'),
    S3_BUCKET: z.string().optional().default(''),
    S3_REGION: z.string().optional().default('us-east-1'),
    S3_ENDPOINT: z.string().optional().default(''),
    S3_ACCESS_KEY_ID: z.string().optional().default(''),
    S3_SECRET_ACCESS_KEY: z.string().optional().default(''),
    S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).optional().default('false'),
    S3_SSE: z.string().optional().default('AES256'),
    MAX_UPLOAD_SIZE_MB: z.coerce
      .number()
      .int()
      .min(1, 'MAX_UPLOAD_SIZE_MB must be between 1 and 50')
      .max(50, 'MAX_UPLOAD_SIZE_MB must be between 1 and 50')
      .default(10),

    // Module 6 — Internal Node.js -> FastAPI AI service integration
    INTERNAL_SERVICE_SECRET: z.string().optional().default(''),
    AI_SERVICE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(60000)
      .default(15000),
    AI_SERVICE_MAX_RETRIES: z.coerce
      .number()
      .int()
      .min(0)
      .max(3)
      .default(1),

    // Module 8 — Live STT & explicit dual consent policy configuration
    CONSENT_POLICY_VERSION: z.string().min(1).default('consent-v1.0'),
    TRANSCRIPT_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(365)
      .default(30),
    MAX_AUDIO_CHUNK_MB: z.coerce
      .number()
      .int()
      .min(1)
      .max(10)
      .default(5),
    MAX_AUDIO_CHUNK_DURATION_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(30000)
      .default(15000),
    MAX_CONCURRENT_STT_PER_ROOM: z.coerce
      .number()
      .int()
      .min(1)
      .max(8)
      .default(2),

    // Module 9 — Live answer evaluation (interviewer-only, consent-gated)
    MAX_CONCURRENT_EVAL_PER_ROOM: z.coerce
      .number()
      .int()
      .min(1)
      .max(4)
      .default(1),
    EVAL_MAX_CONTEXT_SEGMENTS: z.coerce
      .number()
      .int()
      .min(4)
      .max(60)
      .default(24),
    EVAL_AUTO_SILENCE_MS: z.coerce
      .number()
      .int()
      .min(3000)
      .max(30000)
      .default(8000),

    // Module 11C — Redis & BullMQ background job orchestration (optional, graceful fallback)
    REDIS_ENABLED: z.enum(['true', 'false']).default('false'),
    REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
    JOB_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
    JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(3),
    JOB_BACKOFF_MS: z.coerce.number().int().min(200).max(60000).default(2000),
    JOB_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300000).default(90000),
    JOB_FALLBACK_SYNC: z.enum(['true', 'false']).default('true'),
  })
  .superRefine((data, ctx) => {
    const isProduction = data.NODE_ENV === 'production';
    const cookieSecure =
      data.COOKIE_SECURE !== undefined ? data.COOKIE_SECURE === 'true' : isProduction;

    // Browsers reject SameSite=None cookies unless Secure=true is also set.
    if (data.COOKIE_SAME_SITE === 'none' && !cookieSecure) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true when COOKIE_SAME_SITE is "none"',
      });
    }

    if (isProduction && !cookieSecure) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true in production',
      });
    }

    const lowered = data.JWT_ACCESS_SECRET.toLowerCase();
    if (
      isProduction &&
      PLACEHOLDER_SECRET_MARKERS.some((marker) => lowered.includes(marker))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_ACCESS_SECRET'],
        message: 'JWT_ACCESS_SECRET cannot use a placeholder value in production',
      });
    }

    const internalSecret = (data.INTERNAL_SERVICE_SECRET || '').trim();
    if (internalSecret && internalSecret.length < 16) {
      ctx.addIssue({
        code: 'custom',
        path: ['INTERNAL_SERVICE_SECRET'],
        message: 'INTERNAL_SERVICE_SECRET must be at least 16 characters long',
      });
    }
    if (
      isProduction &&
      (!internalSecret ||
        PLACEHOLDER_MARKERS_MATCH(internalSecret))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['INTERNAL_SERVICE_SECRET'],
        message: 'INTERNAL_SERVICE_SECRET must be set to a strong value in production',
      });
    }
    if (data.STORAGE_DRIVER === 's3' && !data.S3_BUCKET.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['S3_BUCKET'],
        message: 'S3_BUCKET is required when STORAGE_DRIVER is "s3"',
      });
    }
  });

function PLACEHOLDER_MARKERS_MATCH(value) {
  const lowered = value.toLowerCase();
  return PLACEHOLDER_SECRET_MARKERS.some((marker) => lowered.includes(marker));
}

/**
 * Parses and validates raw environment input, returning a frozen config object.
 * Exported separately so tests can validate edge cases without mutating process.env.
 */
export function loadEnv(rawEnv = process.env) {
  const result = envSchema.safeParse(rawEnv);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');

    throw new Error(`Invalid server environment configuration:\n${details}`);
  }

  const isProduction = result.data.NODE_ENV === 'production';
  const cookieSecure =
    result.data.COOKIE_SECURE !== undefined
      ? result.data.COOKIE_SECURE === 'true'
      : isProduction;

  const clientOrigins = result.data.CLIENT_ORIGIN.split(',').map((origin) =>
    origin.trim().replace(/\/+$/, '')
  );

  const stunUrls = result.data.STUN_URLS.split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  const turnUrls = result.data.TURN_URLS.split(',')
    .map((u) => u.trim())
    .filter(Boolean);

  return Object.freeze({
    ...result.data,
    CLIENT_ORIGINS: Object.freeze(clientOrigins),
    STUN_URLS: Object.freeze(stunUrls),
    TURN_URLS: Object.freeze(turnUrls),
    AI_SERVICE_BASE_URL: result.data.AI_SERVICE_BASE_URL.replace(/\/+$/, ''),
    MAX_UPLOAD_SIZE_BYTES: result.data.MAX_UPLOAD_SIZE_MB * 1024 * 1024,
    MAX_AUDIO_CHUNK_BYTES: result.data.MAX_AUDIO_CHUNK_MB * 1024 * 1024,
    COOKIE_SECURE: cookieSecure,
    REDIS_ENABLED: result.data.REDIS_ENABLED === 'true',
    JOB_FALLBACK_SYNC: result.data.JOB_FALLBACK_SYNC === 'true',
    S3_FORCE_PATH_STYLE: result.data.S3_FORCE_PATH_STYLE === 'true',
    isProduction,
  });
}

// Fail fast on import when running the actual server process.
export const env = loadEnv();

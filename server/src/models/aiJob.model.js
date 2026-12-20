import mongoose from 'mongoose';

export const AI_JOB_TYPES = Object.freeze([
  'resume_parse',
  'question_generation',
  'report_generation',
]);

export const AI_JOB_STATUSES = Object.freeze([
  'queued',
  'processing',
  'completed',
  'failed',
]);

/**
 * Persistent source of truth for asynchronous BullMQ background jobs (Module 11C).
 *
 * Security invariants:
 * - Redis payloads carry ONLY compact reference IDs — raw resumes, transcripts,
 *   and audio are NEVER placed in Redis.
 * - `idempotencyKey` prevents duplicate processing of repeated enqueue requests.
 * - TTL index (`expiresAt`) automatically cleans up stale job records after 30 days.
 */
const aiJobSchema = new mongoose.Schema(
  {
    jobId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    roomId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewRoom',
      required: true,
      index: true,
    },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    type: {
      type: String,
      enum: AI_JOB_TYPES,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: AI_JOB_STATUSES,
      default: 'queued',
      index: true,
    },
    executionMode: {
      type: String,
      enum: ['bullmq', 'sync_fallback'],
      default: 'bullmq',
    },
    targetId: {
      type: String,
      default: null,
    },
    resourceVersion: {
      type: Number,
      default: null,
    },
    options: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    attempts: {
      type: Number,
      default: 0,
    },
    maxAttempts: {
      type: Number,
      default: 3,
    },
    resultRef: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    errorCode: {
      type: String,
      default: null,
    },
    errorMessage: {
      type: String,
      default: null,
    },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      index: { expireAfterSeconds: 0 },
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

aiJobSchema.index({ roomId: 1, createdAt: -1 });

export const AIJob = mongoose.models.AIJob || mongoose.model('AIJob', aiJobSchema);

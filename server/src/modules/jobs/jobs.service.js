import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { AIJob, AI_JOB_TYPES } from '../../models/aiJob.model.js';
import { InterviewRoom } from '../../models/interviewRoom.model.js';
import { AppError } from '../../utils/AppError.js';
import { requireRoomMembership } from '../rooms/rooms.service.js';
import { assertSafeJobPayload } from '../../services/jobs/queue.js';
import { processAiJob } from '../../services/jobs/processors.js';

export const enqueueJobSchema = z.object({
  roomId: z.string().trim().min(1),
  type: z.enum(AI_JOB_TYPES),
  idempotencyKey: z.string().trim().min(6).max(160).optional(),
  options: z
    .object({
      requestedCount: z.number().int().min(10).max(15).optional(),
      difficulty: z.enum(['easy', 'medium', 'hard', 'mixed']).optional(),
    })
    .optional(),
});

function assertValidObjectId(id, label = 'ID') {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(400, 'INVALID_ID', `Invalid ${label}`);
  }
}

export function serializeJob(doc) {
  return {
    jobId: doc.jobId,
    roomId: String(doc.roomId),
    type: doc.type,
    status: doc.status,
    executionMode: doc.executionMode || 'bullmq',
    resourceVersion: doc.resourceVersion ?? null,
    attempts: doc.attempts || 0,
    maxAttempts: doc.maxAttempts || 3,
    resultRef: doc.resultRef || null,
    errorCode: doc.errorCode || null,
    errorMessage: doc.errorMessage || null,
    startedAt: doc.startedAt || null,
    completedAt: doc.completedAt || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

/**
 * Enqueues a background AI job with idempotency, role authorization, Redis payload
 * privacy checks, and graceful fallback when Redis/workers are offline.
 */
export async function enqueueAiJob({ payload, user, config, jobQueue, storage, aiClient }) {
  assertValidObjectId(payload.roomId, 'room ID');
  const room = await InterviewRoom.findById(payload.roomId).lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }

  const membership = await requireRoomMembership(payload.roomId, user._id);

  // Interviewer-only job types MUST enforce role before queueing.
  if (
    (payload.type === 'question_generation' || payload.type === 'report_generation') &&
    membership.role !== 'interviewer'
  ) {
    throw new AppError(
      403,
      'INTERVIEWER_ONLY',
      `Only the interviewer can enqueue ${payload.type} jobs.`
    );
  }

  const expectedPrepVersion =
    payload.type === 'question_generation' ? room.prepVersion || 1 : null;

  const idempotencyKey =
    payload.idempotencyKey ||
    `idem:${payload.roomId}:${payload.type}:v${expectedPrepVersion ?? 0}:${user._id}`;

  // Idempotent return if an active or already-completed job matches this key.
  const existing = await AIJob.findOne({ idempotencyKey }).lean();
  if (existing && existing.status !== 'failed') {
    return { duplicate: true, job: serializeJob(existing) };
  }

  const jobId = `job-${crypto.randomUUID()}`;
  const jobDoc = await AIJob.create({
    jobId,
    idempotencyKey: existing ? `${idempotencyKey}:retry:${Date.now()}` : idempotencyKey,
    roomId: payload.roomId,
    requestedBy: user._id,
    type: payload.type,
    status: 'queued',
    executionMode: 'bullmq',
    resourceVersion: expectedPrepVersion,
    options: payload.options || {},
    maxAttempts: config.JOB_MAX_ATTEMPTS || 3,
  });

  // Compact ID-only payload — NO raw resumes, transcripts, notes, or audio in Redis!
  const queuePayload = {
    jobId,
    roomId: String(payload.roomId),
    type: payload.type,
    requestedById: String(user._id),
    expectedPrepVersion,
    options: payload.options || {},
  };
  assertSafeJobPayload(queuePayload);

  const enqueueResult = await jobQueue.enqueue({
    jobId,
    type: payload.type,
    payload: queuePayload,
  });

  if (enqueueResult.queued) {
    return { duplicate: false, queued: true, job: serializeJob(jobDoc.toObject()) };
  }

  // Graceful Redis-down fallback: keep the platform working synchronously if enabled.
  if (!config.JOB_FALLBACK_SYNC) {
    jobDoc.status = 'failed';
    jobDoc.errorCode = enqueueResult.reason || 'QUEUE_UNAVAILABLE';
    jobDoc.errorMessage = 'Background job queue is currently unavailable.';
    await jobDoc.save();
    throw new AppError(
      503,
      'QUEUE_UNAVAILABLE',
      'Background job queue is temporarily unavailable. Normal interviews continue uninterrupted.'
    );
  }

  jobDoc.executionMode = 'sync_fallback';
  await jobDoc.save();
  await processAiJob(queuePayload, { config, storage, aiClient }).catch(() => {});
  const refreshed = await AIJob.findOne({ jobId }).lean();
  return {
    duplicate: false,
    queued: false,
    fallback: true,
    job: serializeJob(refreshed || jobDoc.toObject()),
  };
}

export async function getAuthorizedJobStatus(jobId, user) {
  const job = await AIJob.findOne({ jobId }).lean();
  if (!job) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found');
  }
  const membership = await requireRoomMembership(String(job.roomId), user._id);
  if (
    (job.type === 'question_generation' || job.type === 'report_generation') &&
    membership.role !== 'interviewer'
  ) {
    throw new AppError(
      403,
      'INTERVIEWER_ONLY',
      'Only the interviewer can view this job status.'
    );
  }
  return serializeJob(job);
}

export async function listRoomJobs(roomId, user) {
  assertValidObjectId(roomId, 'room ID');
  const membership = await requireRoomMembership(roomId, user._id);

  const filter = { roomId };
  if (membership.role !== 'interviewer') {
    filter.type = 'resume_parse';
  }
  const docs = await AIJob.find(filter).sort({ createdAt: -1 }).limit(30).lean();
  return docs.map(serializeJob);
}

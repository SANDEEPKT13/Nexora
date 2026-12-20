import { AIJob } from '../../models/aiJob.model.js';
import { User } from '../../models/user.model.js';
import { InterviewRoom } from '../../models/interviewRoom.model.js';
import { parseActiveResume } from '../../modules/files/files.service.js';
import { generateQuestionSet } from '../../modules/questions/questions.service.js';
import { generateInterviewReport } from '../../modules/reports/reports.service.js';
import { AppError } from '../../utils/AppError.js';
import { logger } from '../../utils/logger.js';

/**
 * Executes a single background AI job safely with atomic duplicate-claim protection.
 *
 * Security & reliability invariants:
 * - Atomically transitions MongoDB `AIJob` from `queued`/`failed` -> `processing`,
 *   guaranteeing two workers can NEVER process the same job concurrently.
 * - Loads authoritative data from MongoDB + storage (never from Redis).
 * - Rechecks room membership, consent/permission, and resource version via the
 *   existing domain services before invoking FastAPI and before persisting results.
 */
export async function processAiJob(jobPayload, { config, storage, aiClient }) {
  const { jobId, roomId, type, requestedById, expectedPrepVersion, options = {} } = jobPayload;

  // Atomic claim guard: prevents duplicate processing across worker retries/restarts.
  const jobDoc = await AIJob.findOneAndUpdate(
    {
      jobId,
      status: { $in: ['queued', 'failed'] },
    },
    {
      $set: {
        status: 'processing',
        startedAt: new Date(),
        errorCode: null,
        errorMessage: null,
      },
      $inc: { attempts: 1 },
    },
    { returnDocument: 'after' }
  );

  if (!jobDoc) {
    // Already processing or completed — idempotent no-op.
    logger.info('ai_job_skipped_duplicate', { event: 'job_duplicate_skip', jobId, type });
    return { skipped: true };
  }

  try {
    const user = await User.findById(requestedById).lean();
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Job requester no longer exists');
    }

    // Recheck resource version so stale queued jobs do not overwrite newer state.
    if (expectedPrepVersion !== null && expectedPrepVersion !== undefined) {
      const room = await InterviewRoom.findById(roomId).select('prepVersion').lean();
      if (!room) {
        throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
      }
      if ((room.prepVersion || 1) !== expectedPrepVersion) {
        jobDoc.status = 'failed';
        jobDoc.errorCode = 'STALE_RESOURCE_VERSION';
        jobDoc.errorMessage = 'Interview context changed before this job started.';
        jobDoc.completedAt = new Date();
        await jobDoc.save();
        return { skipped: true, reason: 'STALE_RESOURCE_VERSION' };
      }
    }

    let resultRef = null;
    if (type === 'resume_parse') {
      const parsed = await parseActiveResume({ roomId, user, storage, aiClient });
      resultRef = {
        fileId: parsed?.id || null,
        parseStatus: parsed?.resumeParsing?.status || 'completed',
      };
    } else if (type === 'question_generation') {
      const set = await generateQuestionSet({
        roomId,
        user,
        requestedCount: options.requestedCount || 12,
        difficulty: options.difficulty || 'mixed',
        aiClient,
      });
      resultRef = {
        questionSetId: set?.id || null,
        version: set?.version || null,
        status: set?.status || 'completed',
      };
    } else if (type === 'report_generation') {
      const report = await generateInterviewReport({
        roomId,
        user,
        aiClient,
      });
      resultRef = {
        reportId: report?.id || null,
        version: report?.version || null,
        status: report?.status || 'draft',
      };
    } else {
      throw new AppError(400, 'UNKNOWN_JOB_TYPE', `Unsupported job type: ${type}`);
    }

    jobDoc.status = 'completed';
    jobDoc.resultRef = resultRef;
    jobDoc.completedAt = new Date();
    await jobDoc.save();
    logger.info('ai_job_completed', { event: 'job_completed', jobId, roomId, type });
    return { skipped: false, resultRef };
  } catch (err) {
    const errorCode = err instanceof AppError ? err.code : 'JOB_FAILED';
    const errorMessage =
      err instanceof AppError ? err.message : 'Background AI job failed unexpectedly.';

    jobDoc.status = 'failed';
    jobDoc.errorCode = errorCode;
    jobDoc.errorMessage = errorMessage;
    jobDoc.completedAt = new Date();
    await jobDoc.save();

    logger.warn('ai_job_failed', {
      event: 'job_failed',
      jobId,
      roomId,
      type,
      errorCode,
      attempt: jobDoc.attempts,
    });
    throw err;
  }
}

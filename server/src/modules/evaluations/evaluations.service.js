import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { InterviewRoom } from '../../models/interviewRoom.model.js';
import { QuestionSet } from '../../models/questionSet.model.js';
import { TranscriptSegment } from '../../models/transcriptSegment.model.js';
import {
  ASSESSMENT_STATUSES,
  AnswerEvaluation,
  FOLLOWUP_ITEM_STATUSES,
} from '../../models/answerEvaluation.model.js';
import { AppError } from '../../utils/AppError.js';
import { requireRoomMembership } from '../rooms/rooms.service.js';
import { verifyActiveConsentSession } from '../transcription/consent.service.js';
import { tryAcquireEvalSlot } from '../transcription/transcriptionControl.js';

export const evaluateAnswerSchema = z.object({
  questionId: z.string().trim().min(1).max(120),
  segmentIds: z.array(z.string().trim().min(1)).max(60).optional(),
  triggerMode: z.enum(['manual', 'auto']).default('manual'),
  forceRefresh: z.boolean().optional().default(false),
});

export const overrideEvaluationSchema = z
  .object({
    status: z.enum(ASSESSMENT_STATUSES).nullable().optional(),
    technicalScore: z.number().min(0).max(10).nullable().optional(),
    completenessScore: z.number().min(0).max(10).nullable().optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one override field to update.',
  });

export const updateFollowUpStatusSchema = z.object({
  status: z.enum(FOLLOWUP_ITEM_STATUSES),
});

function assertValidObjectId(id, label = 'ID') {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(400, 'INVALID_ID', `Invalid ${label}`);
  }
}

async function requireInterviewer(roomId, userId) {
  assertValidObjectId(roomId, 'room ID');
  const room = await InterviewRoom.findById(roomId).lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }
  const membership = await requireRoomMembership(roomId, userId);
  if (membership.role !== 'interviewer') {
    throw new AppError(
      403,
      'INTERVIEWER_ONLY',
      'Only the interviewer can access live answer evaluations.'
    );
  }
  return { room, membership };
}

export function serializeEvaluation(doc) {
  return {
    id: String(doc._id),
    roomId: String(doc.roomId),
    transcriptionSessionId: doc.transcriptionSessionId,
    questionSetId: doc.questionSetId ? String(doc.questionSetId) : null,
    questionId: doc.questionId,
    questionTextSnapshot: doc.questionTextSnapshot,
    rubricVersion: doc.rubricVersion || 'rubric-v1',
    triggerMode: doc.triggerMode || 'manual',
    status: doc.status,
    relevantSegmentIds: doc.relevantSegmentIds || [],
    aiEvaluationId: doc.aiEvaluationId || '',
    answerSummary: doc.answerSummary || '',
    assessmentStatus: doc.assessmentStatus || null,
    technicalScore: doc.technicalScore ?? null,
    completenessScore: doc.completenessScore ?? null,
    correctConcepts: doc.correctConcepts || [],
    missingConcepts: doc.missingConcepts || [],
    misconceptions: doc.misconceptions || [],
    supportingExcerpts: (doc.supportingExcerpts || []).map((e) => ({
      segmentId: e.segmentId,
      quote: e.quote,
      startMs: e.startMs || 0,
    })),
    interviewerFeedback: doc.interviewerFeedback || '',
    limitations: doc.limitations || [],
    followUpItems: (doc.followUpItems || []).map((f) => ({
      id: f.id,
      text: f.text,
      rationale: f.rationale || '',
      focus: f.focus || 'probe',
      status: f.status || 'pending',
    })),
    interviewerOverride: {
      status: doc.interviewerOverride?.status ?? null,
      technicalScore: doc.interviewerOverride?.technicalScore ?? null,
      completenessScore: doc.interviewerOverride?.completenessScore ?? null,
      notes: doc.interviewerOverride?.notes || '',
      updatedAt: doc.interviewerOverride?.updatedAt || null,
    },
    modelUsed: doc.modelUsed || '',
    promptVersion: doc.promptVersion || '',
    executionTimeMs: doc.executionTimeMs || 0,
    tokenUsage: {
      inputTokens: doc.tokenUsage?.inputTokens || 0,
      outputTokens: doc.tokenUsage?.outputTokens || 0,
      totalTokens: doc.tokenUsage?.totalTokens || 0,
    },
    attempts: doc.attempts || 0,
    warnings: doc.warnings || [],
    errorCode: doc.errorCode || null,
    errorMessage: doc.errorMessage || null,
    evaluatedAt: doc.evaluatedAt || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function buildContextHash({ questionId, rubricVersion, sessionId, segments }) {
  const payload = JSON.stringify({
    questionId,
    rubricVersion,
    sessionId,
    segments: segments.map((s) => [String(s._id), s.text || '', s.startMs || 0]),
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function toSegmentInput(doc) {
  return {
    segment_id: String(doc._id),
    speaker_role: doc.speakerRole,
    text: doc.text || '',
    start_ms: doc.startMs || 0,
    end_ms: doc.endMs || 0,
    status: doc.status || 'completed',
  };
}

/**
 * Evaluates a candidate's answer window against the selected interview question.
 *
 * Security & correctness invariants:
 * - Interviewer-only access verified server-side.
 * - Requires live dual consent (`verifyActiveConsentSession`) BEFORE, DURING
 *   (via AbortSignal), and AFTER FastAPI responds. Revocation discards late results.
 * - Reuses cached completed evaluation when question, rubric, consent session,
 *   and transcript segments are unchanged (`contextHash`).
 * - Blocks overlapping concurrent evaluations per room (`409 EVALUATION_IN_PROGRESS`).
 */
export async function evaluateCandidateAnswer({
  roomId,
  user,
  payload,
  config,
  aiClient,
}) {
  const { room } = await requireInterviewer(roomId, user._id);

  const consentCheck = await verifyActiveConsentSession(roomId);
  if (!consentCheck.active) {
    throw new AppError(
      403,
      'CONSENT_REQUIRED',
      'Active dual consent from both participants is required for AI evaluation.'
    );
  }
  const activeSessionId = consentCheck.sessionId;

  // Locate selected question from the room's latest question set.
  const latestSet = await QuestionSet.findOne({ roomId })
    .sort({ version: -1 })
    .lean();
  if (!latestSet) {
    throw new AppError(
      404,
      'QUESTION_SET_NOT_FOUND',
      'Generate interview questions before evaluating candidate answers.'
    );
  }

  const question = (latestSet.questions || []).find((q) => q.id === payload.questionId);
  if (!question) {
    throw new AppError(404, 'QUESTION_NOT_FOUND', 'Selected question not found.');
  }
  const rubricVersion = `qs-v${latestSet.version}`;

  // Fetch room transcript segments in deterministic chronological order.
  const allSegments = await TranscriptSegment.find({
    roomId,
    status: 'completed',
  })
    .sort({ startMs: 1, sequence: 1, _id: 1 })
    .lean();

  let answerSegments = [];
  if (payload.segmentIds && payload.segmentIds.length > 0) {
    const idSet = new Set(payload.segmentIds);
    answerSegments = allSegments.filter(
      (s) => s.speakerRole === 'candidate' && idSet.has(String(s._id))
    );
  } else {
    // Group trailing contiguous candidate turn (from after the last interviewer line).
    const maxWindow = Math.min(config.EVAL_MAX_CONTEXT_SEGMENTS, 20);
    const trailing = [];
    for (let i = allSegments.length - 1; i >= 0; i -= 1) {
      const seg = allSegments[i];
      if (seg.speakerRole === 'interviewer' && trailing.length > 0) break;
      if (seg.speakerRole === 'candidate') {
        trailing.unshift(seg);
        if (trailing.length >= maxWindow) break;
      }
    }
    answerSegments = trailing;
  }

  const recentContextLimit = Math.min(config.EVAL_MAX_CONTEXT_SEGMENTS, 16);
  const answerIdSet = new Set(answerSegments.map((s) => String(s._id)));
  const recentContextSegments = allSegments
    .filter((s) => !answerIdSet.has(String(s._id)))
    .slice(-recentContextLimit);

  const contextHash = buildContextHash({
    questionId: question.id,
    rubricVersion,
    sessionId: activeSessionId,
    segments: answerSegments,
  });

  // Cache reuse: avoid paying for identical unchanged evaluations.
  if (!payload.forceRefresh) {
    const cached = await AnswerEvaluation.findOne({
      roomId,
      questionId: question.id,
      contextHash,
      transcriptionSessionId: activeSessionId,
      status: 'completed',
    })
      .sort({ createdAt: -1 })
      .lean();
    if (cached) {
      return {
        cached: true,
        discarded: false,
        evaluation: serializeEvaluation(cached),
      };
    }
  }

  // Acquire in-memory evaluation slot so overlapping evaluations cannot race.
  const slot = tryAcquireEvalSlot(roomId, config.MAX_CONCURRENT_EVAL_PER_ROOM);
  if (!slot) {
    throw new AppError(
      409,
      'EVALUATION_IN_PROGRESS',
      'An evaluation is already running for this room. Please wait for it to finish.'
    );
  }

  const priorCompleted = await AnswerEvaluation.findOne({
    roomId,
    status: 'completed',
  })
    .sort({ createdAt: -1 })
    .select('updatedInterviewSummary')
    .lean();

  const evalRequest = {
    room_id: String(roomId),
    question: {
      question_id: question.id,
      question_text: question.questionText,
      category: question.category,
      difficulty: question.difficulty,
      expected_answer_points: question.expectedAnswerPoints || [],
      evaluation_rubric: question.evaluationRubric || '',
      rubric_version: rubricVersion,
    },
    answer_segments: answerSegments.map(toSegmentInput),
    recent_context_segments: recentContextSegments.map(toSegmentInput),
    prior_interview_summary: priorCompleted?.updatedInterviewSummary || '',
    job_role: room.jobRole || '',
    trigger_mode: payload.triggerMode || 'manual',
  };

  let aiResponse;
  try {
    aiResponse = await aiClient.evaluateAnswer(evalRequest, {
      signal: slot.controller.signal,
    });
  } catch (err) {
    if (err instanceof AppError && err.code === 'REQUEST_ABORTED') {
      return { cached: false, discarded: true, evaluation: null };
    }
    const postErrorCheck = await verifyActiveConsentSession(roomId, activeSessionId);
    if (!postErrorCheck.active) {
      return { cached: false, discarded: true, evaluation: null };
    }
    const failedDoc = await AnswerEvaluation.create({
      roomId,
      createdBy: user._id,
      transcriptionSessionId: activeSessionId,
      questionSetId: latestSet._id,
      questionId: question.id,
      questionTextSnapshot: question.questionText,
      rubricVersion,
      triggerMode: payload.triggerMode || 'manual',
      status: 'failed',
      relevantSegmentIds: answerSegments.map((s) => String(s._id)),
      contextHash,
      errorCode: err instanceof AppError ? err.code : 'EVALUATION_FAILED',
      errorMessage:
        err instanceof AppError
          ? err.message
          : 'Live answer evaluation failed. Your interview can continue normally.',
      evaluatedAt: new Date(),
    });
    return {
      cached: false,
      discarded: false,
      evaluation: serializeEvaluation(failedDoc.toObject()),
    };
  } finally {
    slot.release();
  }

  // CRITICAL REVOCATION RACE GUARD:
  // Recheck live consent AND matching session ID AFTER FastAPI responds.
  const postCheck = await verifyActiveConsentSession(roomId, activeSessionId);
  if (!postCheck.active) {
    return { cached: false, discarded: true, evaluation: null };
  }

  const isCompleted = aiResponse?.status === 'completed';
  const followUpItems = (aiResponse?.follow_up_questions || []).map((f, idx) => ({
    id: `fu-${crypto.randomUUID().slice(0, 8)}-${idx}`,
    text: f.text,
    rationale: f.rationale || '',
    focus: f.focus || 'probe',
    status: 'pending',
  }));

  const doc = await AnswerEvaluation.create({
    roomId,
    createdBy: user._id,
    transcriptionSessionId: activeSessionId,
    questionSetId: latestSet._id,
    questionId: question.id,
    questionTextSnapshot: question.questionText,
    rubricVersion: aiResponse?.rubric_version || rubricVersion,
    triggerMode: payload.triggerMode || 'manual',
    status: isCompleted ? 'completed' : 'failed',
    relevantSegmentIds: aiResponse?.relevant_segment_ids || answerSegments.map((s) => String(s._id)),
    contextHash,
    aiEvaluationId: aiResponse?.evaluation_id || '',
    answerSummary: aiResponse?.answer_summary || '',
    assessmentStatus: isCompleted ? aiResponse?.assessment_status || 'insufficient_evidence' : null,
    technicalScore:
      isCompleted && aiResponse?.assessment_status !== 'insufficient_evidence'
        ? (aiResponse?.technical_score ?? null)
        : null,
    completenessScore:
      isCompleted && aiResponse?.assessment_status !== 'insufficient_evidence'
        ? (aiResponse?.completeness_score ?? null)
        : null,
    correctConcepts: aiResponse?.correct_concepts || [],
    missingConcepts: aiResponse?.missing_concepts || [],
    misconceptions: aiResponse?.misconceptions || [],
    supportingExcerpts: (aiResponse?.supporting_excerpts || []).map((e) => ({
      segmentId: e.segment_id,
      quote: e.quote,
      startMs: e.start_ms || 0,
    })),
    interviewerFeedback: aiResponse?.interviewer_feedback || '',
    limitations: aiResponse?.limitations || [],
    updatedInterviewSummary: aiResponse?.updated_interview_summary || '',
    followUpItems,
    modelUsed: aiResponse?.model_used || '',
    promptVersion: aiResponse?.prompt_version || '',
    executionTimeMs: aiResponse?.execution_time_ms || 0,
    tokenUsage: {
      inputTokens: aiResponse?.token_usage?.input_tokens || 0,
      outputTokens: aiResponse?.token_usage?.output_tokens || 0,
      totalTokens: aiResponse?.token_usage?.total_tokens || 0,
    },
    attempts: aiResponse?.attempts || 0,
    warnings: aiResponse?.warnings || [],
    errorCode: isCompleted ? null : aiResponse?.error_code || 'EVALUATION_FAILED',
    errorMessage: isCompleted
      ? null
      : aiResponse?.error_message || 'Evaluation could not be completed.',
    evaluatedAt: new Date(),
  });

  return {
    cached: false,
    discarded: false,
    evaluation: serializeEvaluation(doc.toObject()),
  };
}

export async function listRoomEvaluations(roomId, user, { limit = 50, skip = 0 } = {}) {
  await requireInterviewer(roomId, user._id);
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const safeSkip = Math.max(0, Number(skip) || 0);
  const docs = await AnswerEvaluation.find({ roomId })
    .sort({ createdAt: -1 })
    .skip(safeSkip)
    .limit(safeLimit)
    .lean();
  return docs.map(serializeEvaluation);
}

export async function updateEvaluationOverride(roomId, evaluationId, user, updates) {
  await requireInterviewer(roomId, user._id);
  assertValidObjectId(evaluationId, 'evaluation ID');

  const doc = await AnswerEvaluation.findOne({ _id: evaluationId, roomId });
  if (!doc) {
    throw new AppError(404, 'EVALUATION_NOT_FOUND', 'Evaluation not found.');
  }

  // Strictly mutate ONLY `interviewerOverride`, preserving original AI assessment fields.
  const current = doc.interviewerOverride || {};
  doc.interviewerOverride = {
    status: updates.status !== undefined ? updates.status : (current.status ?? null),
    technicalScore:
      updates.technicalScore !== undefined
        ? updates.technicalScore
        : (current.technicalScore ?? null),
    completenessScore:
      updates.completenessScore !== undefined
        ? updates.completenessScore
        : (current.completenessScore ?? null),
    notes: updates.notes !== undefined ? updates.notes : (current.notes || ''),
    updatedAt: new Date(),
    updatedBy: user._id,
  };
  await doc.save();
  return serializeEvaluation(doc.toObject());
}

export async function updateFollowUpStatus(roomId, evaluationId, followUpId, user, status) {
  await requireInterviewer(roomId, user._id);
  assertValidObjectId(evaluationId, 'evaluation ID');

  const doc = await AnswerEvaluation.findOne({ _id: evaluationId, roomId });
  if (!doc) {
    throw new AppError(404, 'EVALUATION_NOT_FOUND', 'Evaluation not found.');
  }

  const item = (doc.followUpItems || []).find((f) => f.id === followUpId);
  if (!item) {
    throw new AppError(404, 'FOLLOWUP_NOT_FOUND', 'Follow-up suggestion not found.');
  }

  item.status = status;
  await doc.save();
  return serializeEvaluation(doc.toObject());
}

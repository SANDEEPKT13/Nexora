import mongoose from 'mongoose';
import { InterviewRoom } from '../../models/interviewRoom.model.js';
import { FileRecord } from '../../models/file.model.js';
import { QuestionSet } from '../../models/questionSet.model.js';
import { AppError } from '../../utils/AppError.js';
import { requireRoomMembership } from '../rooms/rooms.service.js';
import { emitToInterviewers } from '../../sockets/index.js';

function assertValidObjectId(id, label = 'room ID') {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(400, 'INVALID_ID', `Invalid ${label}`);
  }
}

function serializeQuestionSet(doc) {
  if (!doc) return null;
  const sortedQuestions = [...(doc.questions || [])]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((q) => ({
      id: q.id,
      questionText: q.questionText,
      category: q.category,
      difficulty: q.difficulty,
      relevantReference: q.relevantReference,
      rationale: q.rationale,
      expectedAnswerPoints: q.expectedAnswerPoints || [],
      evaluationRubric: q.evaluationRubric,
      followUpQuestions: q.followUpQuestions || [],
      status: q.status || 'pending',
      order: q.order ?? 0,
    }));

  return {
    id: String(doc._id),
    roomId: String(doc.roomId),
    version: doc.version,
    status: doc.status,
    resumeFileId: doc.resumeFileId ? String(doc.resumeFileId) : null,
    prepVersion: doc.prepVersion,
    requestedCount: doc.requestedCount,
    difficulty: doc.difficulty,
    questions: sortedQuestions,
    candidateAnalysis: doc.candidateAnalysis || null,
    jobAnalysis: doc.jobAnalysis || null,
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
    isStale: Boolean(doc.isStale),
    errorCode: doc.errorCode || null,
    errorMessage: doc.errorMessage || null,
    generatedAt: doc.generatedAt || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

async function requireInterviewer(roomId, userId) {
  assertValidObjectId(roomId, 'room ID');
  const room = await InterviewRoom.findById(roomId);
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }
  const membership = await requireRoomMembership(roomId, userId);
  if (membership.role !== 'interviewer') {
    throw new AppError(
      403,
      'INTERVIEWER_ONLY',
      'Only the interviewer can access AI-generated interview questions'
    );
  }
  return room;
}

/**
 * Increments `prepVersion` and flags existing completed question sets as stale
 * whenever resume or interview preparation context changes.
 */
export async function markRoomQuestionSetsStale(roomId, io = null) {
  if (!mongoose.Types.ObjectId.isValid(roomId)) return;

  await InterviewRoom.updateOne({ _id: roomId }, { $inc: { prepVersion: 1 } });
  const result = await QuestionSet.updateMany(
    { roomId, status: 'completed', isStale: false },
    { $set: { isStale: true } }
  );

  if (result.modifiedCount > 0 && io) {
    emitToInterviewers(io, String(roomId), 'ai:questions-stale', {
      roomId: String(roomId),
      isStale: true,
    });
  }
}

/**
 * Records explicit candidate permission to send minimized resume/profile data
 * to the external LLM provider for interviewer question generation.
 */
export async function updateAiQuestionPermission(roomId, user, decision) {
  assertValidObjectId(roomId, 'room ID');
  const room = await InterviewRoom.findById(roomId);
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }

  const membership = await requireRoomMembership(roomId, user._id);
  if (membership.role !== 'candidate') {
    throw new AppError(
      403,
      'CANDIDATE_ONLY',
      'Only the candidate can grant or revoke AI resume analysis permission'
    );
  }
  if (room.status === 'completed') {
    throw new AppError(409, 'ROOM_COMPLETED', 'This interview has already ended');
  }

  const nextStatus = decision === 'grant' ? 'granted' : 'revoked';
  room.aiQuestionPermission = {
    status: nextStatus,
    updatedAt: new Date(),
    updatedBy: user._id,
  };
  await room.save();

  return {
    roomId: String(room._id),
    aiQuestionPermission: room.aiQuestionPermission,
  };
}

/**
 * Runs the LangGraph question-generation workflow through the Express AI client.
 * Strictly interviewer-only and gated on explicit candidate permission.
 */
export async function generateQuestionSet({
  roomId,
  user,
  requestedCount,
  difficulty,
  aiClient,
  io = null,
}) {
  const room = await requireInterviewer(roomId, user._id);

  if (room.status === 'completed') {
    throw new AppError(409, 'ROOM_COMPLETED', 'Cannot generate questions after an interview has ended');
  }

  if (room.aiQuestionPermission?.status !== 'granted') {
    throw new AppError(
      403,
      'CANDIDATE_PERMISSION_REQUIRED',
      'Candidate must explicitly allow AI analysis before generating questions.'
    );
  }

  // Prevent concurrent duplicate generation requests for the same room.
  const inFlight = await QuestionSet.exists({ roomId, status: 'processing' });
  if (inFlight) {
    throw new AppError(
      409,
      'GENERATION_IN_PROGRESS',
      'Question generation is already running for this room.'
    );
  }

  // Load parsed text from the active resume if available (select hidden field explicitly).
  const activeResume = await FileRecord.findOne({
    roomId,
    purpose: 'resume',
    isActiveResume: true,
  })
    .select('+resumeParsing.extractedText')
    .lean();

  const resumeText =
    activeResume?.resumeParsing?.status === 'completed'
      ? activeResume.resumeParsing.extractedText || ''
      : '';

  const latestSet = await QuestionSet.findOne({ roomId }).sort({ version: -1 }).lean();
  const nextVersion = (latestSet?.version || 0) + 1;
  const startPrepVersion = room.prepVersion || 1;

  let questionSet;
  try {
    questionSet = await QuestionSet.create({
      roomId,
      version: nextVersion,
      createdBy: user._id,
      resumeFileId: activeResume?._id || null,
      prepVersion: startPrepVersion,
      status: 'processing',
      requestedCount,
      difficulty,
    });
  } catch (err) {
    if (err?.code === 11000) {
      throw new AppError(
        409,
        'GENERATION_IN_PROGRESS',
        'A concurrent question generation request is already in progress.'
      );
    }
    throw err;
  }

  if (io) {
    emitToInterviewers(io, roomId, 'ai:questions-status', {
      roomId,
      questionSetId: String(questionSet._id),
      version: nextVersion,
      status: 'processing',
    });
  }

  let aiResponse;
  try {
    aiResponse = await aiClient.generateQuestions({
      room_id: String(roomId),
      job_role: room.jobRole,
      job_description: room.preparation?.jobDescription || '',
      experience_level: room.preparation?.candidateExperienceLevel || '',
      skills: room.preparation?.candidateSkills || [],
      experience_summary: room.preparation?.candidateSummary || '',
      resume_text: resumeText,
      difficulty,
      requested_count: requestedCount,
    });
  } catch (err) {
    questionSet.status = 'failed';
    questionSet.errorCode = err instanceof AppError ? err.code : 'AI_SERVICE_UNAVAILABLE';
    questionSet.errorMessage =
      err instanceof AppError
        ? err.message
        : 'AI service is currently unavailable. Your interview can continue normally.';
    await questionSet.save();

    const serializedFail = serializeQuestionSet(questionSet.toObject());
    if (io) {
      emitToInterviewers(io, roomId, 'ai:questions-status', {
        roomId,
        questionSetId: serializedFail.id,
        version: serializedFail.version,
        status: 'failed',
        errorCode: serializedFail.errorCode,
        errorMessage: serializedFail.errorMessage,
      });
    }
    return serializedFail;
  }

  // Re-check room prepVersion to flag stale if candidate/interviewer modified inputs mid-flight.
  const latestRoom = await InterviewRoom.findById(roomId).select('prepVersion').lean();
  const becameStale = (latestRoom?.prepVersion || startPrepVersion) !== startPrepVersion;

  if (aiResponse?.status !== 'completed') {
    questionSet.status = 'failed';
    questionSet.modelUsed = aiResponse?.model_used || '';
    questionSet.promptVersion = aiResponse?.prompt_version || '';
    questionSet.executionTimeMs = Number(aiResponse?.execution_time_ms) || 0;
    questionSet.attempts = Number(aiResponse?.attempts) || 0;
    questionSet.warnings = Array.isArray(aiResponse?.warnings) ? aiResponse.warnings : [];
    questionSet.errorCode = aiResponse?.error_code || 'GENERATION_FAILED';
    questionSet.errorMessage =
      aiResponse?.error_message || 'Failed to generate valid interview questions.';
    await questionSet.save();
  } else {
    const mappedQuestions = (aiResponse.questions || []).map((q, index) => ({
      id: q.id,
      questionText: q.question_text,
      category: q.category,
      difficulty: q.difficulty,
      relevantReference: q.relevant_reference,
      rationale: q.rationale,
      expectedAnswerPoints: q.expected_answer_points || [],
      evaluationRubric: q.evaluation_rubric,
      followUpQuestions: q.follow_up_questions || [],
      status: q.status || 'pending',
      order: index,
    }));

    questionSet.status = 'completed';
    questionSet.questions = mappedQuestions;
    questionSet.candidateAnalysis = aiResponse.candidate_analysis || null;
    questionSet.jobAnalysis = aiResponse.job_analysis || null;
    questionSet.modelUsed = aiResponse.model_used || '';
    questionSet.promptVersion = aiResponse.prompt_version || '';
    questionSet.executionTimeMs = Number(aiResponse.execution_time_ms) || 0;
    questionSet.tokenUsage = {
      inputTokens: Number(aiResponse.token_usage?.input_tokens) || 0,
      outputTokens: Number(aiResponse.token_usage?.output_tokens) || 0,
      totalTokens: Number(aiResponse.token_usage?.total_tokens) || 0,
    };
    questionSet.attempts = Number(aiResponse.attempts) || 1;
    questionSet.warnings = Array.isArray(aiResponse.warnings) ? aiResponse.warnings : [];
    questionSet.isStale = becameStale;
    questionSet.generatedAt = new Date();
    await questionSet.save();
  }

  const serialized = serializeQuestionSet(questionSet.toObject());
  if (io) {
    emitToInterviewers(
      io,
      roomId,
      serialized.status === 'completed' ? 'ai:questions-ready' : 'ai:questions-status',
      {
        roomId,
        questionSet: serialized,
        status: serialized.status,
      }
    );
  }

  return serialized;
}

export async function getLatestQuestionSet(roomId, user) {
  await requireInterviewer(roomId, user._id);
  const latest = await QuestionSet.findOne({ roomId }).sort({ version: -1 }).lean();
  const versions = await QuestionSet.find({ roomId })
    .select('version status isStale generatedAt createdAt requestedCount difficulty')
    .sort({ version: -1 })
    .lean();

  return {
    questionSet: serializeQuestionSet(latest),
    versions: versions.map((v) => ({
      id: String(v._id),
      version: v.version,
      status: v.status,
      isStale: Boolean(v.isStale),
      requestedCount: v.requestedCount,
      difficulty: v.difficulty,
      generatedAt: v.generatedAt || v.createdAt,
    })),
  };
}

export async function updateQuestionItem(roomId, user, questionId, updates) {
  await requireInterviewer(roomId, user._id);
  const set = await QuestionSet.findOne({ roomId, status: 'completed' }).sort({ version: -1 });
  if (!set) {
    throw new AppError(404, 'QUESTION_SET_NOT_FOUND', 'No generated question set found');
  }

  const target = set.questions.find((q) => q.id === questionId);
  if (!target) {
    throw new AppError(404, 'QUESTION_NOT_FOUND', 'Question not found in active set');
  }

  Object.assign(target, updates);
  await set.save();
  return serializeQuestionSet(set.toObject());
}

export async function deleteQuestionItem(roomId, user, questionId) {
  await requireInterviewer(roomId, user._id);
  const set = await QuestionSet.findOne({ roomId, status: 'completed' }).sort({ version: -1 });
  if (!set) {
    throw new AppError(404, 'QUESTION_SET_NOT_FOUND', 'No generated question set found');
  }

  const beforeLen = set.questions.length;
  set.questions = set.questions
    .filter((q) => q.id !== questionId)
    .map((q, idx) => {
      q.order = idx;
      return q;
    });

  if (set.questions.length === beforeLen) {
    throw new AppError(404, 'QUESTION_NOT_FOUND', 'Question not found in active set');
  }

  await set.save();
  return serializeQuestionSet(set.toObject());
}

export async function reorderQuestionItems(roomId, user, orderedIds) {
  await requireInterviewer(roomId, user._id);
  const set = await QuestionSet.findOne({ roomId, status: 'completed' }).sort({ version: -1 });
  if (!set) {
    throw new AppError(404, 'QUESTION_SET_NOT_FOUND', 'No generated question set found');
  }

  const byId = new Map(set.questions.map((q) => [q.id, q]));
  const next = [];
  const used = new Set();

  for (const id of orderedIds) {
    if (byId.has(id) && !used.has(id)) {
      const q = byId.get(id);
      q.order = next.length;
      next.push(q);
      used.add(id);
    }
  }
  for (const q of set.questions) {
    if (!used.has(q.id)) {
      q.order = next.length;
      next.push(q);
    }
  }

  set.questions = next;
  await set.save();
  return serializeQuestionSet(set.toObject());
}

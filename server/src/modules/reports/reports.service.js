import mongoose from 'mongoose';
import { z } from 'zod';
import { InterviewRoom } from '../../models/interviewRoom.model.js';
import { QuestionSet } from '../../models/questionSet.model.js';
import { ConsentRecord } from '../../models/consentRecord.model.js';
import { TranscriptSegment } from '../../models/transcriptSegment.model.js';
import { AnswerEvaluation } from '../../models/answerEvaluation.model.js';
import { InterviewReport } from '../../models/interviewReport.model.js';
import { AppError } from '../../utils/AppError.js';
import { requireRoomMembership } from '../rooms/rooms.service.js';

export const editReportSchema = z
  .object({
    executiveSummary: z.string().trim().min(5).max(2000).optional(),
    strengths: z.array(z.string().trim().min(1).max(300)).max(12).optional(),
    areasForImprovement: z.array(z.string().trim().min(1).max(300)).max(12).optional(),
    learningRecommendations: z
      .array(
        z.object({
          topic: z.string().trim().min(2).max(160),
          rationale: z.string().trim().min(3).max(400),
          suggestedAction: z.string().trim().min(5).max(400),
          priority: z.enum(['high', 'medium', 'low']).default('medium'),
        })
      )
      .max(8)
      .optional(),
    interviewerNotes: z.string().trim().max(4000).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update.',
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
      'Only the interviewer can perform this report action.'
    );
  }
  return { room, membership };
}

/**
 * Checks whether dual AI consent was validly granted and not explicitly revoked by a
 * participant before the interview ended.
 *
 * Note: Ending the room (`stopConsentSessionOnRoomEnd`) flips `overallState` to `revoked`
 * solely to stop live microphone capture, while keeping each participant's decision field intact.
 */
async function assertValidReportConsent(roomId) {
  const consent = await ConsentRecord.findOne({ roomId }).lean();
  if (!consent) {
    throw new AppError(
      403,
      'CONSENT_REQUIRED',
      'Dual AI processing consent is required before generating a report.'
    );
  }
  const bothGranted =
    consent.interviewer?.status === 'granted' && consent.candidate?.status === 'granted';
  if (!bothGranted) {
    throw new AppError(
      403,
      'CONSENT_REQUIRED',
      'Both participants must have granted AI consent (and not revoked it) before generating a report.'
    );
  }
  return consent;
}

function normalizeRecommendations(list) {
  return (list || []).map((r) => ({
    topic: r.topic || '',
    rationale: r.rationale || '',
    suggestedAction: r.suggestedAction || r.suggested_action || '',
    priority: r.priority || 'medium',
  }));
}

/**
 * Merges immutable `aiReport` with separate `interviewerEdits` strictly for interviewer display/PDF.
 */
export function buildEffectiveInterviewerReport(doc) {
  const ai = doc.aiReport || {};
  const edits = doc.interviewerEdits || {};
  const cov = ai.question_coverage || {};

  return {
    id: String(doc._id),
    roomId: String(doc.roomId),
    version: doc.version,
    status: doc.status,
    aiReportId: doc.aiReportId || ai.report_id || '',
    interviewTitle: ai.interview_title || '',
    jobRole: ai.job_role || '',
    durationSeconds: ai.duration_seconds || 0,
    candidateProfileSummary: ai.candidate_profile_summary || '',
    overallSummary: edits.executiveSummary ?? ai.overall_summary ?? '',
    technicalAnalysis: ai.technical_analysis || '',
    problemSolvingAssessment: ai.problem_solving_assessment || null,
    conceptualUnderstanding: ai.conceptual_understanding || '',
    questionCoverage: {
      totalQuestions: cov.total_questions || 0,
      askedCount: cov.asked_count || 0,
      skippedCount: cov.skipped_count || 0,
      unansweredCount: cov.unanswered_count || 0,
      evaluatedCount: cov.evaluated_count || 0,
      validScoredCount: cov.valid_scored_count || 0,
      insufficientEvidenceCount: cov.insufficient_evidence_count || 0,
      coverageRatio: cov.coverage_ratio || 0,
    },
    technicalScore: ai.technical_score ?? null,
    completenessScore: ai.completeness_score ?? null,
    problemSolvingScore: ai.problem_solving_score ?? null,
    scoringMethodology: ai.scoring_methodology || '',
    skillBreakdown: (ai.skill_breakdown || []).map((s) => ({
      category: s.category,
      questionCount: s.question_count || 0,
      scoredCount: s.scored_count || 0,
      averageTechnicalScore: s.average_technical_score ?? null,
      averageCompletenessScore: s.average_completeness_score ?? null,
      strengthsHint: s.strengths_hint || [],
      gapsHint: s.gaps_hint || [],
    })),
    questionBreakdown: (ai.question_breakdown || []).map((q) => ({
      questionId: q.question_id,
      questionText: q.question_text,
      category: q.category,
      difficulty: q.difficulty,
      questionStatus: q.question_status,
      includedInScore: Boolean(q.included_in_score),
      weight: q.weight || 1,
      assessmentStatus: q.assessment_status || null,
      technicalScore: q.technical_score ?? null,
      completenessScore: q.completeness_score ?? null,
      overrideApplied: Boolean(q.override_applied),
      answerSummary: q.answer_summary || '',
      interviewerFeedback: q.interviewer_feedback || '',
      interviewerNotes: q.interviewer_notes || '',
      correctConcepts: q.correct_concepts || [],
      missingConcepts: q.missing_concepts || [],
      misconceptions: q.misconceptions || [],
    })),
    strengths: Array.isArray(edits.strengths) ? edits.strengths : (ai.strengths || []),
    misconceptions: ai.misconceptions || [],
    areasForImprovement: Array.isArray(edits.areasForImprovement)
      ? edits.areasForImprovement
      : (ai.areas_for_improvement || []),
    learningRecommendations: Array.isArray(edits.learningRecommendations)
      ? normalizeRecommendations(edits.learningRecommendations)
      : normalizeRecommendations(ai.learning_recommendations),
    supportingReferences: (ai.supporting_references || []).map((r) => ({
      segmentId: r.segment_id,
      quote: r.quote,
      startMs: r.start_ms || 0,
    })),
    limitations: ai.limitations || [],
    interviewerNotes: edits.interviewerNotes || ai.interviewer_notes || '',
    hasInterviewerEdits: Boolean(edits.updatedAt),
    originalAiReport: ai,
    approvedAt: doc.approvedAt || null,
    publishedAt: doc.publishedAt || null,
    modelUsed: doc.modelUsed || '',
    promptVersion: doc.promptVersion || '',
    executionTimeMs: doc.executionTimeMs || 0,
    tokenUsage: doc.tokenUsage || { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    errorCode: doc.errorCode || null,
    errorMessage: doc.errorMessage || null,
    generatedAt: doc.generatedAt || doc.createdAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * Materializes the explicit filtered candidate-facing report snapshot upon publishing.
 * Security invariant: strictly excludes private interviewer notes, hidden rubrics,
 * raw evaluation overrides, misconceptions, and internal AI telemetry.
 */
function buildCandidateViewSnapshot(effectiveReport) {
  return {
    id: effectiveReport.id,
    roomId: effectiveReport.roomId,
    version: effectiveReport.version,
    status: 'published',
    interviewTitle: effectiveReport.interviewTitle,
    jobRole: effectiveReport.jobRole,
    durationSeconds: effectiveReport.durationSeconds,
    overallSummary: effectiveReport.overallSummary,
    questionCoverage: {
      totalQuestions: effectiveReport.questionCoverage.totalQuestions,
      askedCount: effectiveReport.questionCoverage.askedCount,
      skippedCount: effectiveReport.questionCoverage.skippedCount,
      validScoredCount: effectiveReport.questionCoverage.validScoredCount,
    },
    technicalScore: effectiveReport.technicalScore,
    completenessScore: effectiveReport.completenessScore,
    problemSolvingScore: effectiveReport.problemSolvingScore,
    scoringMethodology: effectiveReport.scoringMethodology,
    skillBreakdown: effectiveReport.skillBreakdown.map((s) => ({
      category: s.category,
      questionCount: s.questionCount,
      scoredCount: s.scoredCount,
      averageTechnicalScore: s.averageTechnicalScore,
      averageCompletenessScore: s.averageCompletenessScore,
    })),
    strengths: effectiveReport.strengths,
    areasForImprovement: effectiveReport.areasForImprovement,
    learningRecommendations: effectiveReport.learningRecommendations,
    limitations: effectiveReport.limitations,
    publishedAt: new Date().toISOString(),
  };
}

export async function generateInterviewReport({ roomId, user, aiClient }) {
  const { room } = await requireInterviewer(roomId, user._id);

  if (room.status !== 'completed') {
    throw new AppError(
      409,
      'INTERVIEW_NOT_COMPLETED',
      'Complete the interview before generating the final performance report.'
    );
  }

  await assertValidReportConsent(roomId);

  // Prevent concurrent duplicate generation jobs for the same room.
  const inFlight = await InterviewReport.exists({ roomId, status: 'generating' });
  if (inFlight) {
    throw new AppError(
      409,
      'REPORT_GENERATING',
      'A report is already being generated for this interview.'
    );
  }

  const latest = await InterviewReport.findOne({ roomId }).sort({ version: -1 }).lean();
  const nextVersion = latest ? latest.version + 1 : 1;

  let draftDoc;
  try {
    draftDoc = await InterviewReport.create({
      roomId,
      version: nextVersion,
      createdBy: user._id,
      status: 'generating',
    });
  } catch (err) {
    if (err?.code === 11000) {
      throw new AppError(
        409,
        'REPORT_GENERATING',
        'A report generation request is already in progress.'
      );
    }
    throw err;
  }

  const [questionSet, evaluations, segments] = await Promise.all([
    QuestionSet.findOne({ roomId }).sort({ version: -1 }).lean(),
    AnswerEvaluation.find({ roomId, status: 'completed' }).sort({ createdAt: 1 }).lean(),
    TranscriptSegment.find({ roomId, status: 'completed' })
      .sort({ startMs: 1, sequence: 1, _id: 1 })
      .lean(),
  ]);

  const startedAt = room.startedAt ? new Date(room.startedAt) : null;
  const endedAt = room.endedAt ? new Date(room.endedAt) : new Date();
  const durationSeconds = startedAt
    ? Math.max(0, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000))
    : 0;

  const requestPayload = {
    room_id: String(roomId),
    report_version: nextVersion,
    interview_title: room.title,
    job_role: room.jobRole,
    experience_level: room.preparation?.candidateExperienceLevel || '',
    skills: room.preparation?.candidateSkills || [],
    candidate_summary: room.preparation?.candidateSummary || '',
    duration_seconds: durationSeconds,
    started_at: startedAt ? startedAt.toISOString() : null,
    ended_at: endedAt.toISOString(),
    questions: (questionSet?.questions || []).map((q) => ({
      question_id: q.id,
      question_text: q.questionText,
      category: q.category,
      difficulty: q.difficulty,
      status: q.status,
      evaluation_rubric: q.evaluationRubric || '',
    })),
    evaluations: evaluations.map((ev) => ({
      evaluation_id: String(ev._id),
      question_id: ev.questionId,
      assessment_status: ev.assessmentStatus,
      technical_score: ev.technicalScore ?? null,
      completeness_score: ev.completenessScore ?? null,
      override_status: ev.interviewerOverride?.status ?? null,
      override_technical_score: ev.interviewerOverride?.technicalScore ?? null,
      override_completeness_score: ev.interviewerOverride?.completenessScore ?? null,
      correct_concepts: ev.correctConcepts || [],
      missing_concepts: ev.missingConcepts || [],
      misconceptions: ev.misconceptions || [],
      answer_summary: ev.answerSummary || '',
      interviewer_feedback: ev.interviewerFeedback || '',
      interviewer_notes: ev.interviewerOverride?.notes || '',
      supporting_segment_ids: ev.relevantSegmentIds || [],
    })),
    transcript_segments: segments.map((s) => ({
      segment_id: String(s._id),
      speaker_role: s.speakerRole,
      text: s.text || '',
      start_ms: s.startMs || 0,
    })),
    interviewer_notes: evaluations
      .map((ev) => ev.interviewerOverride?.notes)
      .filter(Boolean)
      .join('\n'),
  };

  let aiResponse;
  try {
    aiResponse = await aiClient.generateReport(requestPayload);
  } catch (err) {
    draftDoc.status = 'failed';
    draftDoc.errorCode = err instanceof AppError ? err.code : 'REPORT_FAILED';
    draftDoc.errorMessage =
      err instanceof AppError
        ? err.message
        : 'Report generation failed due to an AI service error.';
    await draftDoc.save();
    return buildEffectiveInterviewerReport(draftDoc.toObject());
  }

  // Recheck consent right before persisting the AI report result.
  await assertValidReportConsent(roomId).catch(async () => {
    draftDoc.status = 'failed';
    draftDoc.errorCode = 'CONSENT_REVOKED';
    draftDoc.errorMessage = 'Consent was revoked before the report could be saved.';
    await draftDoc.save();
    throw new AppError(403, 'CONSENT_REVOKED', 'Consent was revoked before saving report.');
  });

  if (aiResponse?.status !== 'completed') {
    draftDoc.status = 'failed';
    draftDoc.modelUsed = aiResponse?.model_used || '';
    draftDoc.promptVersion = aiResponse?.prompt_version || '';
    draftDoc.errorCode = aiResponse?.error_code || 'REPORT_FAILED';
    draftDoc.errorMessage = aiResponse?.error_message || 'Report generation failed.';
    await draftDoc.save();
    return buildEffectiveInterviewerReport(draftDoc.toObject());
  }

  draftDoc.status = 'draft';
  draftDoc.aiReportId = aiResponse.report_id || '';
  draftDoc.aiReport = aiResponse;
  draftDoc.modelUsed = aiResponse.model_used || '';
  draftDoc.promptVersion = aiResponse.prompt_version || '';
  draftDoc.executionTimeMs = aiResponse.execution_time_ms || 0;
  draftDoc.tokenUsage = {
    inputTokens: aiResponse.token_usage?.input_tokens || 0,
    outputTokens: aiResponse.token_usage?.output_tokens || 0,
    totalTokens: aiResponse.token_usage?.total_tokens || 0,
  };
  draftDoc.generatedAt = new Date();
  await draftDoc.save();

  return buildEffectiveInterviewerReport(draftDoc.toObject());
}

export async function getReportsForMember(roomId, user) {
  assertValidObjectId(roomId, 'room ID');
  const room = await InterviewRoom.findById(roomId).lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }
  const membership = await requireRoomMembership(roomId, user._id);

  if (membership.role === 'interviewer') {
    const docs = await InterviewReport.find({ roomId }).sort({ version: -1 }).lean();
    return {
      role: 'interviewer',
      roomStatus: room.status,
      reports: docs.map(buildEffectiveInterviewerReport),
    };
  }

  // Candidate STRICTLY sees ONLY the latest explicitly published candidateView snapshot.
  const published = await InterviewReport.findOne({ roomId, status: 'published' })
    .sort({ version: -1 })
    .lean();
  return {
    role: 'candidate',
    roomStatus: room.status,
    reports: published?.candidateView ? [published.candidateView] : [],
  };
}

export async function editInterviewerReport(roomId, reportId, user, updates) {
  await requireInterviewer(roomId, user._id);
  assertValidObjectId(reportId, 'report ID');

  const doc = await InterviewReport.findOne({ _id: reportId, roomId });
  if (!doc) {
    throw new AppError(404, 'REPORT_NOT_FOUND', 'Report not found.');
  }
  if (!['draft', 'approved', 'published'].includes(doc.status)) {
    throw new AppError(409, 'REPORT_NOT_EDITABLE', 'Only completed reports can be edited.');
  }

  const prev = doc.interviewerEdits || {};
  doc.interviewerEdits = {
    executiveSummary:
      updates.executiveSummary !== undefined ? updates.executiveSummary : (prev.executiveSummary ?? null),
    strengths: updates.strengths !== undefined ? updates.strengths : (prev.strengths ?? null),
    areasForImprovement:
      updates.areasForImprovement !== undefined
        ? updates.areasForImprovement
        : (prev.areasForImprovement ?? null),
    learningRecommendations:
      updates.learningRecommendations !== undefined
        ? updates.learningRecommendations
        : (prev.learningRecommendations ?? null),
    interviewerNotes:
      updates.interviewerNotes !== undefined ? updates.interviewerNotes : (prev.interviewerNotes || ''),
    updatedAt: new Date(),
    updatedBy: user._id,
  };

  // Editing an already-approved report moves it back to draft so approval stays explicit.
  if (doc.status === 'approved') {
    doc.status = 'draft';
    doc.approvedAt = null;
    doc.approvedBy = null;
  }

  await doc.save();
  return buildEffectiveInterviewerReport(doc.toObject());
}

export async function approveInterviewReport(roomId, reportId, user) {
  await requireInterviewer(roomId, user._id);
  assertValidObjectId(reportId, 'report ID');

  const doc = await InterviewReport.findOne({ _id: reportId, roomId });
  if (!doc) {
    throw new AppError(404, 'REPORT_NOT_FOUND', 'Report not found.');
  }
  if (!['draft', 'approved'].includes(doc.status)) {
    throw new AppError(409, 'INVALID_REPORT_STATE', 'Only draft reports can be approved.');
  }

  doc.status = 'approved';
  doc.approvedAt = new Date();
  doc.approvedBy = user._id;
  await doc.save();
  return buildEffectiveInterviewerReport(doc.toObject());
}

export async function publishInterviewReport(roomId, reportId, user) {
  await requireInterviewer(roomId, user._id);
  assertValidObjectId(reportId, 'report ID');

  const doc = await InterviewReport.findOne({ _id: reportId, roomId });
  if (!doc) {
    throw new AppError(404, 'REPORT_NOT_FOUND', 'Report not found.');
  }
  if (doc.status !== 'approved') {
    throw new AppError(
      409,
      'APPROVAL_REQUIRED',
      'Interviewer must explicitly approve the report before publishing it to the candidate.'
    );
  }

  const effective = buildEffectiveInterviewerReport(doc.toObject());
  doc.candidateView = buildCandidateViewSnapshot(effective);
  doc.status = 'published';
  doc.publishedAt = new Date();
  doc.publishedBy = user._id;
  await doc.save();
  return {
    report: buildEffectiveInterviewerReport(doc.toObject()),
    candidateView: doc.candidateView,
  };
}

export async function getReportForExport(roomId, reportId, user) {
  assertValidObjectId(roomId, 'room ID');
  assertValidObjectId(reportId, 'report ID');
  const membership = await requireRoomMembership(roomId, user._id);

  const doc = await InterviewReport.findOne({ _id: reportId, roomId }).lean();
  if (!doc) {
    throw new AppError(404, 'REPORT_NOT_FOUND', 'Report not found.');
  }

  if (membership.role === 'interviewer') {
    return {
      isCandidateView: false,
      report: buildEffectiveInterviewerReport(doc),
    };
  }

  if (doc.status !== 'published' || !doc.candidateView) {
    throw new AppError(
      403,
      'REPORT_NOT_PUBLISHED',
      'This report has not been approved and published yet.'
    );
  }
  return {
    isCandidateView: true,
    report: doc.candidateView,
  };
}

export async function getTranscriptForExport(roomId, user) {
  assertValidObjectId(roomId, 'room ID');
  const room = await InterviewRoom.findById(roomId).lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }
  await requireRoomMembership(roomId, user._id);

  const segments = await TranscriptSegment.find({ roomId, status: 'completed' })
    .sort({ startMs: 1, sequence: 1, _id: 1 })
    .lean();

  return { room, segments };
}

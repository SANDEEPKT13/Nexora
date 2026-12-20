import mongoose from 'mongoose';

export const EVALUATION_STATUSES = Object.freeze([
  'processing',
  'completed',
  'failed',
]);

export const ASSESSMENT_STATUSES = Object.freeze([
  'correct',
  'partially_correct',
  'incorrect',
  'insufficient_evidence',
]);

export const FOLLOWUP_ITEM_STATUSES = Object.freeze([
  'pending',
  'asked',
  'skipped',
  'saved',
]);

const excerptSchema = new mongoose.Schema(
  {
    segmentId: { type: String, required: true },
    quote: { type: String, required: true, maxlength: 600 },
    startMs: { type: Number, default: 0 },
  },
  { _id: false }
);

const followUpItemSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    text: { type: String, required: true, maxlength: 500 },
    rationale: { type: String, default: '', maxlength: 300 },
    focus: { type: String, enum: ['probe', 'clarify', 'deepen'], default: 'probe' },
    status: { type: String, enum: FOLLOWUP_ITEM_STATUSES, default: 'pending' },
  },
  { _id: false }
);

const interviewerOverrideSchema = new mongoose.Schema(
  {
    status: { type: String, enum: [...ASSESSMENT_STATUSES, null], default: null },
    technicalScore: { type: Number, min: 0, max: 10, default: null },
    completenessScore: { type: Number, min: 0, max: 10, default: null },
    notes: { type: String, default: '', maxlength: 2000 },
    updatedAt: { type: Date, default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { _id: false }
);

/**
 * Interviewer-only persisted live answer evaluation.
 *
 * Authorization & integrity invariants:
 * - NEVER exposed via candidate REST endpoints or shared Socket.io channels.
 * - Original AI output fields remain untouched when the interviewer saves notes/overrides
 *   inside `interviewerOverride`.
 * - `contextHash` enables idempotent cache reuse when question, rubric, session,
 *   and transcript segments have not changed.
 */
const answerEvaluationSchema = new mongoose.Schema(
  {
    roomId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewRoom',
      required: true,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    transcriptionSessionId: {
      type: String,
      required: true,
      index: true,
    },
    questionSetId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'QuestionSet',
      default: null,
    },
    questionId: {
      type: String,
      required: true,
      trim: true,
    },
    questionTextSnapshot: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    rubricVersion: {
      type: String,
      default: 'rubric-v1',
    },
    triggerMode: {
      type: String,
      enum: ['manual', 'auto'],
      default: 'manual',
    },
    status: {
      type: String,
      enum: EVALUATION_STATUSES,
      default: 'processing',
      index: true,
    },
    relevantSegmentIds: {
      type: [String],
      default: [],
    },
    contextHash: {
      type: String,
      required: true,
      index: true,
    },
    // Immutable AI output fields
    aiEvaluationId: { type: String, default: '' },
    answerSummary: { type: String, default: '' },
    assessmentStatus: {
      type: String,
      enum: [...ASSESSMENT_STATUSES, null],
      default: null,
    },
    technicalScore: { type: Number, min: 0, max: 10, default: null },
    completenessScore: { type: Number, min: 0, max: 10, default: null },
    correctConcepts: { type: [String], default: [] },
    missingConcepts: { type: [String], default: [] },
    misconceptions: { type: [String], default: [] },
    supportingExcerpts: { type: [excerptSchema], default: [] },
    interviewerFeedback: { type: String, default: '' },
    limitations: { type: [String], default: [] },
    updatedInterviewSummary: { type: String, default: '' },
    followUpItems: { type: [followUpItemSchema], default: [] },

    // Separate interviewer judgment & notes (never mutates AI fields above)
    interviewerOverride: {
      type: interviewerOverrideSchema,
      default: () => ({}),
    },

    modelUsed: { type: String, default: '' },
    promptVersion: { type: String, default: '' },
    executionTimeMs: { type: Number, default: 0 },
    tokenUsage: {
      inputTokens: { type: Number, default: 0 },
      outputTokens: { type: Number, default: 0 },
      totalTokens: { type: Number, default: 0 },
    },
    attempts: { type: Number, default: 0 },
    warnings: { type: [String], default: [] },
    errorCode: { type: String, default: null },
    errorMessage: { type: String, default: null },
    evaluatedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

answerEvaluationSchema.index({ roomId: 1, createdAt: -1 });
answerEvaluationSchema.index({ roomId: 1, questionId: 1, contextHash: 1, transcriptionSessionId: 1 });

export const AnswerEvaluation =
  mongoose.models.AnswerEvaluation ||
  mongoose.model('AnswerEvaluation', answerEvaluationSchema);

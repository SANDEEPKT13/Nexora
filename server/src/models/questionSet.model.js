import mongoose from 'mongoose';

export const QUESTION_SET_STATUSES = Object.freeze([
  'pending',
  'processing',
  'completed',
  'failed',
]);
export const QUESTION_CATEGORIES = Object.freeze([
  'technical',
  'project-based',
  'problem-solving',
  'behavioral',
]);
export const QUESTION_DIFFICULTIES = Object.freeze(['easy', 'medium', 'hard']);
export const QUESTION_ITEM_STATUSES = Object.freeze(['pending', 'asked', 'skipped']);

const questionItemSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    questionText: { type: String, required: true, trim: true, maxlength: 600 },
    category: { type: String, enum: QUESTION_CATEGORIES, required: true },
    difficulty: { type: String, enum: QUESTION_DIFFICULTIES, required: true },
    relevantReference: { type: String, required: true, trim: true, maxlength: 240 },
    rationale: { type: String, required: true, trim: true, maxlength: 500 },
    expectedAnswerPoints: { type: [String], default: [] },
    evaluationRubric: { type: String, required: true, trim: true, maxlength: 600 },
    followUpQuestions: { type: [String], default: [] },
    status: { type: String, enum: QUESTION_ITEM_STATUSES, default: 'pending' },
    order: { type: Number, required: true, default: 0 },
  },
  { _id: false }
);

/**
 * Interviewer-only versioned AI question set.
 *
 * Authorization invariant: QuestionSets must NEVER be returned by candidate
 * REST endpoints or broadcast on the shared `room:<roomId>` Socket.io channel.
 */
const questionSetSchema = new mongoose.Schema(
  {
    roomId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewRoom',
      required: true,
      index: true,
    },
    version: {
      type: Number,
      required: true,
      min: 1,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    resumeFileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'File',
      default: null,
    },
    prepVersion: {
      type: Number,
      required: true,
      default: 1,
    },
    status: {
      type: String,
      enum: QUESTION_SET_STATUSES,
      default: 'pending',
      index: true,
    },
    requestedCount: {
      type: Number,
      required: true,
      min: 10,
      max: 15,
    },
    difficulty: {
      type: String,
      enum: ['easy', 'medium', 'hard', 'mixed'],
      default: 'mixed',
    },
    questions: {
      type: [questionItemSchema],
      default: [],
    },
    candidateAnalysis: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    jobAnalysis: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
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
    isStale: { type: Boolean, default: false },
    errorCode: { type: String, default: null },
    errorMessage: { type: String, default: null },
    generatedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

questionSetSchema.index({ roomId: 1, version: 1 }, { unique: true });

export const QuestionSet =
  mongoose.models.QuestionSet || mongoose.model('QuestionSet', questionSetSchema);

import mongoose from 'mongoose';

export const REPORT_STATES = Object.freeze([
  'pending',
  'generating',
  'draft',
  'approved',
  'published',
  'failed',
]);

/**
 * Versioned post-interview performance report.
 *
 * Integrity & privacy invariants:
 * - `aiReport` preserves the original unmodified AI output forever.
 * - `interviewerEdits` stores human review edits and private interviewer notes separately.
 * - `candidateView` is an explicit filtered snapshot created ONLY when the interviewer
 *   approves and publishes the report. It strips private notes, hidden rubrics, raw
 *   overrides, and internal AI telemetry.
 */
const interviewReportSchema = new mongoose.Schema(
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
    status: {
      type: String,
      enum: REPORT_STATES,
      default: 'pending',
      index: true,
    },
    aiReportId: { type: String, default: '' },
    // Original unmodified AI output payload
    aiReport: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    // Separate human edits & private interviewer notes (never mutates aiReport)
    interviewerEdits: {
      executiveSummary: { type: String, default: null, maxlength: 2000 },
      strengths: { type: [String], default: null },
      areasForImprovement: { type: [String], default: null },
      learningRecommendations: { type: [mongoose.Schema.Types.Mixed], default: null },
      interviewerNotes: { type: String, default: '', maxlength: 4000 },
      updatedAt: { type: Date, default: null },
      updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    },
    // Explicit filtered candidate-facing snapshot materialized ONLY on publish
    candidateView: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    publishedAt: { type: Date, default: null },
    publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    modelUsed: { type: String, default: '' },
    promptVersion: { type: String, default: '' },
    executionTimeMs: { type: Number, default: 0 },
    tokenUsage: {
      inputTokens: { type: Number, default: 0 },
      outputTokens: { type: Number, default: 0 },
      totalTokens: { type: Number, default: 0 },
    },
    errorCode: { type: String, default: null },
    errorMessage: { type: String, default: null },
    generatedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

interviewReportSchema.index({ roomId: 1, version: 1 }, { unique: true });
// Supports dashboard reportStatus lookups and candidate latest published query.
interviewReportSchema.index({ roomId: 1, status: 1, version: -1 });

export const InterviewReport =
  mongoose.models.InterviewReport ||
  mongoose.model('InterviewReport', interviewReportSchema);

import mongoose from 'mongoose';

export const PARTICIPANT_CONSENT_STATES = Object.freeze([
  'pending',
  'granted',
  'denied',
  'revoked',
]);
export const OVERALL_CONSENT_STATES = Object.freeze([
  'pending',
  'active',
  'denied',
  'revoked',
]);

const participantDecisionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    status: {
      type: String,
      enum: PARTICIPANT_CONSENT_STATES,
      default: 'pending',
    },
    updatedAt: { type: Date, default: null },
  },
  { _id: false }
);

const consentEventSchema = new mongoose.Schema(
  {
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    actorRole: { type: String, enum: ['interviewer', 'candidate'], required: true },
    action: {
      type: String,
      enum: ['granted', 'denied', 'revoked', 'session_started', 'session_stopped'],
      required: true,
    },
    sessionId: { type: String, default: null },
    policyVersion: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false }
);

/**
 * Authoritative room-specific consent state machine for live STT and evaluation.
 *
 * Separate from Module 7's resume-analysis permission (`aiQuestionPermission`).
 * Invariant: audio transcription is permitted ONLY when `overallState === 'active'`
 * AND `activeSessionId` matches the request's session ID.
 */
const consentRecordSchema = new mongoose.Schema(
  {
    roomId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewRoom',
      required: true,
      unique: true,
      index: true,
    },
    overallState: {
      type: String,
      enum: OVERALL_CONSENT_STATES,
      default: 'pending',
    },
    activeSessionId: {
      type: String,
      default: null,
    },
    policyVersion: {
      type: String,
      required: true,
      default: 'consent-v1.0',
    },
    interviewer: {
      type: participantDecisionSchema,
      default: () => ({ status: 'pending' }),
    },
    candidate: {
      type: participantDecisionSchema,
      default: () => ({ status: 'pending' }),
    },
    events: {
      type: [consentEventSchema],
      default: [],
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const ConsentRecord =
  mongoose.models.ConsentRecord ||
  mongoose.model('ConsentRecord', consentRecordSchema);

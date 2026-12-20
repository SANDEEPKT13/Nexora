import mongoose from 'mongoose';
import { ROOM_ROLES } from './roomMembership.model.js';

export const TRANSCRIPT_SEGMENT_STATUSES = Object.freeze([
  'completed',
  'silence',
  'failed',
]);

/**
 * Persisted live transcript segment attributed strictly from authenticated room membership.
 *
 * Invariants:
 * - Unique compound index `(roomId, speakerId, chunkId)` prevents duplicate segments on retry.
 * - TTL index on `expiresAt` enforces the configurable retention policy automatically.
 */
const transcriptSegmentSchema = new mongoose.Schema(
  {
    roomId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewRoom',
      required: true,
      index: true,
    },
    transcriptionSessionId: {
      type: String,
      required: true,
      index: true,
    },
    speakerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    speakerName: {
      type: String,
      default: 'Participant',
      trim: true,
    },
    speakerRole: {
      type: String,
      enum: ROOM_ROLES,
      required: true,
    },
    chunkId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    sequence: {
      type: Number,
      required: true,
      min: 0,
    },
    text: {
      type: String,
      default: '',
      trim: true,
      maxlength: 10000,
    },
    startMs: {
      type: Number,
      required: true,
      min: 0,
    },
    endMs: {
      type: Number,
      required: true,
      min: 0,
    },
    durationMs: {
      type: Number,
      required: true,
      min: 0,
    },
    processedAt: {
      type: Date,
      default: Date.now,
    },
    status: {
      type: String,
      enum: TRANSCRIPT_SEGMENT_STATUSES,
      default: 'completed',
    },
    errorCode: {
      type: String,
      default: null,
    },
    errorMessage: {
      type: String,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expireAfterSeconds: 0 },
    },
  },
  {
    timestamps: false,
    versionKey: false,
  }
);

transcriptSegmentSchema.index({ roomId: 1, speakerId: 1, chunkId: 1 }, { unique: true });
transcriptSegmentSchema.index({ roomId: 1, startMs: 1, sequence: 1, _id: 1 });
// Covering index matching listTranscriptSegments filter + chronological sort.
transcriptSegmentSchema.index({ roomId: 1, status: 1, startMs: 1, sequence: 1, _id: 1 });

export const TranscriptSegment =
  mongoose.models.TranscriptSegment ||
  mongoose.model('TranscriptSegment', transcriptSegmentSchema);

import mongoose from 'mongoose';

export const ROOM_STATUSES = Object.freeze(['waiting', 'active', 'completed']);
export const MAX_ROOM_PARTICIPANTS = 2;

/**
 * Private 1:1 interview room model.
 *
 * Concurrency invariant: storing `candidateId` directly on this document lets us
 * claim the single candidate seat with an atomic `findOneAndUpdate` — guaranteeing
 * a strict 2-participant cap even on standalone MongoDB without multi-document transactions.
 */
const interviewRoomSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: 3,
      maxlength: 120,
    },
    jobRole: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    inviteCode: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    candidateId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    maxParticipants: {
      type: Number,
      default: MAX_ROOM_PARTICIPANTS,
      immutable: true,
    },
    status: {
      type: String,
      enum: ROOM_STATUSES,
      default: 'waiting',
      index: true,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    endedAt: {
      type: Date,
      default: null,
    },
    endedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const InterviewRoom =
  mongoose.models.InterviewRoom ||
  mongoose.model('InterviewRoom', interviewRoomSchema);

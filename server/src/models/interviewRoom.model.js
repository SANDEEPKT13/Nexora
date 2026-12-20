import mongoose from 'mongoose';

export const ROOM_STATUSES = Object.freeze(['waiting', 'active', 'completed']);
export const EXPERIENCE_LEVELS = Object.freeze([
  '',
  'intern',
  'junior',
  'mid',
  'senior',
  'staff',
  'lead',
]);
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
    // Module 5 — Active candidate resume & interview preparation context
    // persisted for future AI question generation (Module 7).
    activeResumeFileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'File',
      default: null,
    },
    preparation: {
      candidateExperienceLevel: {
        type: String,
        enum: EXPERIENCE_LEVELS,
        default: '',
      },
      candidateSkills: {
        type: [String],
        default: [],
      },
      candidateSummary: {
        type: String,
        trim: true,
        maxlength: 1500,
        default: '',
      },
      jobDescription: {
        type: String,
        trim: true,
        maxlength: 5000,
        default: '',
      },
      updatedAt: {
        type: Date,
        default: null,
      },
    },
    // Module 7 — Explicit candidate permission required before sending resume/profile
    // context to external LLM providers for interviewer question generation.
    aiQuestionPermission: {
      status: {
        type: String,
        enum: ['pending', 'granted', 'revoked'],
        default: 'pending',
      },
      updatedAt: {
        type: Date,
        default: null,
      },
      updatedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null,
      },
    },
    // Incremented whenever resume or preparation context changes to flag stale question sets.
    prepVersion: {
      type: Number,
      default: 1,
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

import mongoose from 'mongoose';

export const ROOM_ROLES = Object.freeze(['interviewer', 'candidate']);

/**
 * Per-room membership and role assignment.
 *
 * Architectural invariant: roles live strictly on this collection — never on User.
 * Unique compound indexes guarantee at the database level:
 *   1. A user cannot hold duplicate memberships in the same room.
 *   2. A room can have at most one interviewer and at most one candidate.
 */
const roomMembershipSchema = new mongoose.Schema(
  {
    roomId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewRoom',
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    role: {
      type: String,
      enum: ROOM_ROLES,
      required: true,
    },
    joinedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

roomMembershipSchema.index({ roomId: 1, userId: 1 }, { unique: true });
roomMembershipSchema.index({ roomId: 1, role: 1 }, { unique: true });

export const RoomMembership =
  mongoose.models.RoomMembership ||
  mongoose.model('RoomMembership', roomMembershipSchema);

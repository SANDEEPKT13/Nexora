import mongoose from 'mongoose';
import { ROOM_ROLES } from './roomMembership.model.js';

/**
 * Persistent room chat message.
 *
 * Idempotency invariant: the unique index on (roomId, senderId, clientMessageId)
 * prevents duplicate persisted messages if a client retries after a transient blip.
 */
const messageSchema = new mongoose.Schema(
  {
    roomId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewRoom',
      required: true,
      index: true,
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    senderRole: {
      type: String,
      enum: ROOM_ROLES,
      required: true,
    },
    clientMessageId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 2000,
    },
    messageType: {
      type: String,
      enum: ['text', 'file'],
      default: 'text',
    },
    fileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'File',
      default: null,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
  }
);

messageSchema.index({ roomId: 1, senderId: 1, clientMessageId: 1 }, { unique: true });
messageSchema.index({ roomId: 1, createdAt: 1, _id: 1 });

export const Message =
  mongoose.models.Message || mongoose.model('Message', messageSchema);

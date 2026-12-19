import mongoose from 'mongoose';

/**
 * Core User model for NEXORA 2.0.
 *
 * Architectural invariant: users intentionally have NO fixed `candidate` or
 * `interviewer` role field here. Roles are assigned per interview room in
 * Module 3 via a separate RoomMembership collection.
 */
const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 80,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    passwordHash: {
      type: String,
      required: true,
      // Never returned by default in queries.
      select: false,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Defense-in-depth: strip passwordHash even if explicitly selected before serialization.
userSchema.set('toJSON', {
  transform(_doc, ret) {
    delete ret.passwordHash;
    return {
      id: String(ret._id),
      name: ret.name,
      email: ret.email,
      createdAt: ret.createdAt,
      updatedAt: ret.updatedAt,
    };
  },
});

export const User = mongoose.models.User || mongoose.model('User', userSchema);

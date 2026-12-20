import mongoose from 'mongoose';

export const FILE_PURPOSES = Object.freeze(['shared', 'resume']);
export const RESUME_PARSE_STATUSES = Object.freeze([
  'pending',
  'processing',
  'completed',
  'failed',
]);

/**
 * Uploaded file metadata record.
 *
 * Security invariant: `storageKey` and `storageDriver` are internal identifiers
 * used solely by the server's storage service. `toJSON()` deliberately omits
 * them so local disk paths and internal keys are never leaked to clients.
 */
const fileSchema = new mongoose.Schema(
  {
    roomId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InterviewRoom',
      required: true,
      index: true,
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    uploaderRole: {
      type: String,
      enum: ['interviewer', 'candidate'],
      required: true,
    },
    purpose: {
      type: String,
      enum: FILE_PURPOSES,
      default: 'shared',
      index: true,
    },
    originalName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150,
    },
    storageKey: {
      type: String,
      required: true,
      unique: true,
      select: false,
    },
    storageDriver: {
      type: String,
      enum: ['local', 's3'],
      default: 'local',
      select: false,
    },
    mimeType: {
      type: String,
      required: true,
    },
    extension: {
      type: String,
      required: true,
    },
    sizeBytes: {
      type: Number,
      required: true,
      min: 1,
    },
    isActiveResume: {
      type: Boolean,
      default: false,
      index: true,
    },
    // Module 6 — Resume text extraction lifecycle & untrusted extracted text.
    // `extractedText` is excluded from default queries and socket broadcasts.
    resumeParsing: {
      status: {
        type: String,
        enum: RESUME_PARSE_STATUSES,
        default: 'pending',
      },
      extractedText: {
        type: String,
        default: '',
        select: false,
      },
      pageCount: {
        type: Number,
        default: 0,
      },
      charCount: {
        type: Number,
        default: 0,
      },
      truncated: {
        type: Boolean,
        default: false,
      },
      warnings: {
        type: [String],
        default: [],
      },
      errorCode: {
        type: String,
        default: null,
      },
      errorMessage: {
        type: String,
        default: null,
      },
      processingStartedAt: {
        type: Date,
        default: null,
      },
      processedAt: {
        type: Date,
        default: null,
      },
    },
  },
  {
    timestamps: { createdAt: 'uploadedAt', updatedAt: false },
    versionKey: false,
  }
);

fileSchema.index({ roomId: 1, purpose: 1, uploadedAt: -1 });

export const FileRecord =
  mongoose.models.File || mongoose.model('File', fileSchema);

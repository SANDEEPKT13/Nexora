import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { FileRecord } from '../../models/file.model.js';
import { InterviewRoom } from '../../models/interviewRoom.model.js';
import { Message } from '../../models/message.model.js';
import { AppError } from '../../utils/AppError.js';
import { requireRoomMembership, serializeMessage } from '../rooms/rooms.service.js';
import { validateUploadedFile } from './fileValidation.js';

function assertValidObjectId(id, label = 'ID') {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(400, 'INVALID_ID', `Invalid ${label}`);
  }
}

/**
 * Public serializer for file metadata.
 * Deliberately excludes `storageKey` and `storageDriver` so server disk paths
 * are never exposed to browsers.
 */
export function serializeFile(doc) {
  const uploader = doc.uploadedBy;
  return {
    id: String(doc._id),
    roomId: String(doc.roomId),
    uploadedBy: String(uploader?._id || uploader),
    uploaderName: uploader?.name || 'Participant',
    uploaderRole: doc.uploaderRole,
    purpose: doc.purpose,
    originalName: doc.originalName,
    mimeType: doc.mimeType,
    extension: doc.extension,
    sizeBytes: doc.sizeBytes,
    isActiveResume: Boolean(doc.isActiveResume),
    uploadedAt: doc.uploadedAt,
  };
}

function buildStorageKey(roomId, extension) {
  // Random UUID key guarantees zero path traversal and zero filename collisions.
  return `${roomId}/${crypto.randomUUID()}${extension}`;
}

async function assertRoomActiveAndMember(roomId, userId) {
  assertValidObjectId(roomId, 'room ID');
  const room = await InterviewRoom.findById(roomId);
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }
  const membership = await requireRoomMembership(roomId, userId);
  if (room.status === 'completed') {
    throw new AppError(
      409,
      'ROOM_COMPLETED',
      'Cannot modify files after an interview has ended'
    );
  }
  return { room, membership };
}

/**
 * Uploads a general shared file to a room, creates a persistent `file` chat
 * message (metadata only — never binary content), and cleans up orphaned disk
 * files if persistence fails.
 */
export async function uploadSharedFile({ roomId, user, rawFile, config, storage }) {
  const { membership } = await assertRoomActiveAndMember(roomId, user._id);
  const validated = validateUploadedFile(rawFile, {
    purpose: 'shared',
    maxBytes: config.MAX_UPLOAD_SIZE_BYTES,
  });

  const storageKey = buildStorageKey(roomId, validated.extension);
  await storage.saveFile(storageKey, rawFile.buffer, validated.mimeType);

  let fileDoc = null;
  try {
    fileDoc = await FileRecord.create({
      roomId,
      uploadedBy: user._id,
      uploaderRole: membership.role,
      purpose: 'shared',
      originalName: validated.originalName,
      storageKey,
      storageDriver: storage.driver,
      mimeType: validated.mimeType,
      extension: validated.extension,
      sizeBytes: validated.sizeBytes,
      isActiveResume: false,
    });

    const msgDoc = await Message.create({
      roomId,
      senderId: user._id,
      senderRole: membership.role,
      clientMessageId: `file-${fileDoc._id}`,
      content: `Shared file: ${validated.originalName}`,
      messageType: 'file',
      fileId: fileDoc._id,
    });

    const serializedFile = serializeFile({
      ...fileDoc.toObject(),
      uploadedBy: { _id: user._id, name: user.name },
    });

    const serializedMessage = serializeMessage({
      ...msgDoc.toObject(),
      senderId: { _id: user._id, name: user.name },
      fileId: { ...fileDoc.toObject(), uploadedBy: { _id: user._id, name: user.name } },
    });

    return { file: serializedFile, message: serializedMessage };
  } catch (err) {
    // Orphan cleanup: never leave dangling files on disk or DB if either step fails.
    if (fileDoc) {
      await FileRecord.deleteOne({ _id: fileDoc._id }).catch(() => {});
    }
    await storage.deleteFile(storageKey).catch(() => {});
    throw err;
  }
}

/**
 * Uploads or replaces the candidate's designated PDF resume.
 * Strictly restricted to the room's candidate role.
 */
export async function uploadCandidateResume({ roomId, user, rawFile, config, storage }) {
  const { room, membership } = await assertRoomActiveAndMember(roomId, user._id);

  if (membership.role !== 'candidate') {
    throw new AppError(
      403,
      'CANDIDATE_ONLY',
      'Only the candidate can upload or replace the interview resume'
    );
  }

  const validated = validateUploadedFile(rawFile, {
    purpose: 'resume',
    maxBytes: config.MAX_UPLOAD_SIZE_BYTES,
  });

  // Remember previous active resumes (select hidden storageKey for cleanup).
  const previousResumes = await FileRecord.find({
    roomId,
    purpose: 'resume',
  })
    .select('+storageKey')
    .lean();

  const storageKey = buildStorageKey(roomId, validated.extension);
  await storage.saveFile(storageKey, rawFile.buffer, validated.mimeType);

  let newResume = null;
  try {
    newResume = await FileRecord.create({
      roomId,
      uploadedBy: user._id,
      uploaderRole: 'candidate',
      purpose: 'resume',
      originalName: validated.originalName,
      storageKey,
      storageDriver: storage.driver,
      mimeType: validated.mimeType,
      extension: validated.extension,
      sizeBytes: validated.sizeBytes,
      isActiveResume: true,
    });

    room.activeResumeFileId = newResume._id;
    await room.save();
  } catch (err) {
    if (newResume) {
      await FileRecord.deleteOne({ _id: newResume._id }).catch(() => {});
    }
    await storage.deleteFile(storageKey).catch(() => {});
    throw err;
  }

  // Remove superseded resume records and their disk objects cleanly.
  if (previousResumes.length > 0) {
    const oldIds = previousResumes.map((r) => r._id);
    await FileRecord.deleteMany({ _id: { $in: oldIds } }).catch(() => {});
    await Promise.all(
      previousResumes.map((old) =>
        storage.deleteFile(old.storageKey).catch(() => {})
      )
    );
  }

  return serializeFile({
    ...newResume.toObject(),
    uploadedBy: { _id: user._id, name: user.name },
  });
}

export async function listRoomFiles(roomId, user) {
  assertValidObjectId(roomId, 'room ID');
  const room = await InterviewRoom.findById(roomId).lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }
  await requireRoomMembership(roomId, user._id);

  const records = await FileRecord.find({ roomId })
    .populate('uploadedBy', 'name')
    .sort({ uploadedAt: -1 })
    .lean();

  const sharedFiles = [];
  let activeResume = null;

  for (const doc of records) {
    const serialized = serializeFile(doc);
    if (doc.purpose === 'resume' && doc.isActiveResume) {
      activeResume = serialized;
    } else if (doc.purpose === 'shared') {
      sharedFiles.push(serialized);
    }
  }

  return { files: sharedFiles, activeResume };
}

export async function getAuthorizedFileDownload({ roomId, fileId, user, storage }) {
  assertValidObjectId(roomId, 'room ID');
  assertValidObjectId(fileId, 'file ID');

  await requireRoomMembership(roomId, user._id);

  // Scoped query prevents cross-room IDOR even if an attacker guesses another room's fileId.
  const fileDoc = await FileRecord.findOne({ _id: fileId, roomId })
    .select('+storageKey')
    .lean();

  if (!fileDoc) {
    throw new AppError(404, 'FILE_NOT_FOUND', 'File not found in this room');
  }

  let stream;
  try {
    stream = await storage.getFileStream(fileDoc.storageKey);
  } catch {
    throw new AppError(404, 'FILE_MISSING', 'Stored file could not be retrieved');
  }

  return {
    stream,
    originalName: fileDoc.originalName,
    mimeType: fileDoc.mimeType,
    sizeBytes: fileDoc.sizeBytes,
  };
}

export async function deleteAuthorizedFile({ roomId, fileId, user, storage }) {
  assertValidObjectId(roomId, 'room ID');
  assertValidObjectId(fileId, 'file ID');

  const { room, membership } = await assertRoomActiveAndMember(roomId, user._id);

  const fileDoc = await FileRecord.findOne({ _id: fileId, roomId })
    .select('+storageKey')
    .lean();

  if (!fileDoc) {
    throw new AppError(404, 'FILE_NOT_FOUND', 'File not found in this room');
  }

  const isUploader = String(fileDoc.uploadedBy) === String(user._id);
  const isInterviewer = membership.role === 'interviewer';

  if (!isUploader && !isInterviewer) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only the uploader or interviewer can delete this file'
    );
  }

  await FileRecord.deleteOne({ _id: fileDoc._id });

  if (fileDoc.purpose === 'resume' && String(room.activeResumeFileId) === String(fileDoc._id)) {
    room.activeResumeFileId = null;
    await room.save();
  }

  await storage.deleteFile(fileDoc.storageKey).catch(() => {});

  return {
    deletedFileId: String(fileDoc._id),
    purpose: fileDoc.purpose,
  };
}

import path from 'node:path';
import mongoose from 'mongoose';
import { z } from 'zod';
import { InterviewRoom } from '../../models/interviewRoom.model.js';
import { TranscriptSegment } from '../../models/transcriptSegment.model.js';
import { AppError } from '../../utils/AppError.js';
import { requireRoomMembership } from '../rooms/rooms.service.js';
import { verifyActiveConsentSession } from './consent.service.js';
import { tryAcquireSttSlot } from './transcriptionControl.js';

const ALLOWED_AUDIO_EXTS = new Map([
  ['.webm', 'audio/webm'],
  ['.ogg', 'audio/ogg'],
  ['.wav', 'audio/wav'],
  ['.mp4', 'audio/mp4'],
  ['.m4a', 'audio/mp4'],
  ['.mp3', 'audio/mpeg'],
  ['.mpeg', 'audio/mpeg'],
]);

const ALLOWED_AUDIO_MIME_PREFIXES = [
  'audio/webm',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/mp4',
  'audio/x-m4a',
  'audio/mpeg',
  'video/webm',
];

export const consentDecisionSchema = z.object({
  decision: z.enum(['grant', 'deny', 'revoke']),
});

export const chunkMetadataSchema = z.object({
  chunkId: z.string().trim().min(4).max(100),
  sessionId: z.string().trim().min(4).max(100),
  sequence: z.coerce.number().int().min(0).max(100000),
  startMs: z.coerce.number().int().min(0),
  endMs: z.coerce.number().int().min(0),
  durationMs: z.coerce.number().int().min(100),
});

function assertValidObjectId(id, label = 'room ID') {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(400, 'INVALID_ID', `Invalid ${label}`);
  }
}

export function serializeTranscriptSegment(doc) {
  return {
    id: String(doc._id),
    roomId: String(doc.roomId),
    transcriptionSessionId: doc.transcriptionSessionId,
    speakerId: String(doc.speakerId),
    speakerName: doc.speakerName || 'Participant',
    speakerRole: doc.speakerRole,
    chunkId: doc.chunkId,
    sequence: doc.sequence,
    text: doc.text || '',
    startMs: doc.startMs,
    endMs: doc.endMs,
    durationMs: doc.durationMs,
    processedAt: doc.processedAt,
    status: doc.status,
    errorCode: doc.errorCode || null,
    errorMessage: doc.errorMessage || null,
  };
}

function validateAudioChunk(file, config) {
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw new AppError(400, 'AUDIO_REQUIRED', 'Audio chunk is missing or empty');
  }

  if (file.buffer.length > config.MAX_AUDIO_CHUNK_BYTES) {
    throw new AppError(
      413,
      'AUDIO_CHUNK_TOO_LARGE',
      `Audio chunk exceeds ${config.MAX_AUDIO_CHUNK_MB} MB limit`
    );
  }

  const rawExt = path.extname(file.originalname || 'chunk.webm').toLowerCase();
  const canonicalMime = ALLOWED_AUDIO_EXTS.get(rawExt);
  if (!canonicalMime) {
    throw new AppError(
      400,
      'UNSUPPORTED_AUDIO_FORMAT',
      'Unsupported audio format. Allowed: webm, ogg, wav, mp4, m4a, mp3.'
    );
  }

  const declaredMime = String(file.mimetype || canonicalMime).toLowerCase().split(';')[0].trim();
  if (!ALLOWED_AUDIO_MIME_PREFIXES.some((prefix) => declaredMime.startsWith(prefix))) {
    throw new AppError(
      400,
      'INVALID_AUDIO_MIME',
      `Unsupported audio MIME type: ${declaredMime}`
    );
  }

  return { extension: rawExt, mimeType: canonicalMime };
}

/**
 * Ingests a single authenticated participant's audio chunk for chunked STT.
 *
 * Security & correctness invariants:
 * - Speaker identity & role come strictly from authenticated `RoomMembership`.
 * - Dual consent + active session ID are checked BEFORE calling FastAPI AND
 *   rechecked AFTER FastAPI returns, discarding late results from revoked sessions.
 * - Duplicate `(roomId, speakerId, chunkId)` chunks return idempotently without re-billing STT.
 * - Per-room concurrency cap prevents overwhelming Groq Whisper.
 */
export async function ingestAudioChunk({
  roomId,
  user,
  rawFile,
  rawMeta,
  config,
  aiClient,
}) {
  assertValidObjectId(roomId);

  const room = await InterviewRoom.findById(roomId).select('status').lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }
  const membership = await requireRoomMembership(roomId, user._id);

  if (room.status === 'completed') {
    throw new AppError(409, 'ROOM_COMPLETED', 'This interview has already ended');
  }

  const metaParsed = chunkMetadataSchema.safeParse(rawMeta);
  if (!metaParsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      metaParsed.error.issues[0]?.message || 'Invalid audio chunk metadata'
    );
  }
  const meta = metaParsed.data;

  if (meta.endMs < meta.startMs || meta.durationMs > config.MAX_AUDIO_CHUNK_DURATION_MS) {
    throw new AppError(
      400,
      'INVALID_AUDIO_DURATION',
      `Audio chunk duration must not exceed ${config.MAX_AUDIO_CHUNK_DURATION_MS} ms`
    );
  }

  const consentCheck = await verifyActiveConsentSession(roomId, meta.sessionId);
  if (!consentCheck.active) {
    throw new AppError(
      403,
      'CONSENT_REQUIRED',
      'Active dual consent is required before audio transcription can run'
    );
  }

  const audioInfo = validateAudioChunk(rawFile, config);

  // Deduplicate BEFORE invoking FastAPI so retries never waste STT API calls.
  const existing = await TranscriptSegment.findOne({
    roomId,
    speakerId: user._id,
    chunkId: meta.chunkId,
  }).lean();

  if (existing) {
    return {
      duplicate: true,
      discarded: false,
      segment: serializeTranscriptSegment(existing),
    };
  }

  const slot = tryAcquireSttSlot(roomId, config.MAX_CONCURRENT_STT_PER_ROOM);
  if (!slot) {
    throw new AppError(
      429,
      'STT_BACKPRESSURE',
      'Transcription queue is busy; please retry this chunk shortly.'
    );
  }

  let sttResult;
  try {
    sttResult = await aiClient.transcribeAudioChunk({
      buffer: rawFile.buffer,
      filename: `chunk${audioInfo.extension}`,
      mimeType: audioInfo.mimeType,
      roomId,
      chunkId: meta.chunkId,
      signal: slot.controller.signal,
    });
  } catch (err) {
    if (err instanceof AppError && err.code === 'REQUEST_ABORTED') {
      return { duplicate: false, discarded: true, segment: null };
    }
    sttResult = {
      status: 'failed',
      text: '',
      error_code: err instanceof AppError ? err.code : 'STT_PROVIDER_ERROR',
      error_message:
        err instanceof AppError
          ? err.message
          : 'Speech-to-text service failed for this segment.',
    };
  } finally {
    slot.release();
  }

  // CRITICAL REVOCATION RACE GUARD:
  // Recheck live consent AND matching session ID before persisting or broadcasting.
  const postCheck = await verifyActiveConsentSession(roomId, meta.sessionId);
  if (!postCheck.active) {
    return { duplicate: false, discarded: true, segment: null };
  }

  const expiresAt = new Date(
    Date.now() + config.TRANSCRIPT_RETENTION_DAYS * 24 * 60 * 60 * 1000
  );

  const normalizedStatus =
    sttResult?.status === 'completed'
      ? 'completed'
      : sttResult?.status === 'silence'
        ? 'silence'
        : 'failed';

  let segmentDoc;
  try {
    segmentDoc = await TranscriptSegment.create({
      roomId,
      transcriptionSessionId: meta.sessionId,
      speakerId: user._id,
      speakerName: user.name,
      speakerRole: membership.role,
      chunkId: meta.chunkId,
      sequence: meta.sequence,
      text: normalizedStatus === 'completed' ? String(sttResult.text || '').trim() : '',
      startMs: meta.startMs,
      endMs: meta.endMs,
      durationMs: meta.durationMs,
      processedAt: new Date(),
      status: normalizedStatus,
      errorCode: normalizedStatus === 'failed' ? sttResult?.error_code || 'STT_ERROR' : null,
      errorMessage:
        normalizedStatus === 'failed'
          ? sttResult?.error_message || 'Transcription failed for this audio segment.'
          : null,
      expiresAt,
    });
  } catch (err) {
    if (err?.code === 11000) {
      const dupDoc = await TranscriptSegment.findOne({
        roomId,
        speakerId: user._id,
        chunkId: meta.chunkId,
      }).lean();
      return {
        duplicate: true,
        discarded: false,
        segment: dupDoc ? serializeTranscriptSegment(dupDoc) : null,
      };
    }
    throw err;
  }

  return {
    duplicate: false,
    discarded: false,
    segment: serializeTranscriptSegment(segmentDoc.toObject()),
  };
}

export async function listTranscriptSegments(roomId, user, { limit = 200, skip = 0 } = {}) {
  assertValidObjectId(roomId);
  const room = await InterviewRoom.findById(roomId).select('_id').lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }
  await requireRoomMembership(roomId, user._id);

  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 200));
  const safeSkip = Math.max(0, Number(skip) || 0);

  // Return spoken segments and failures in chronological order (omit silence noise).
  const docs = await TranscriptSegment.find({
    roomId,
    status: { $in: ['completed', 'failed'] },
  })
    .sort({ startMs: 1, sequence: 1, _id: 1 })
    .skip(safeSkip)
    .limit(safeLimit)
    .lean();

  return docs.map(serializeTranscriptSegment);
}

/**
 * Deletes persisted transcript segments for an interview room (privacy/deletion control).
 */
export async function deleteRoomTranscripts(roomId, user) {
  assertValidObjectId(roomId);
  const room = await InterviewRoom.findById(roomId).lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }
  await requireRoomMembership(roomId, user._id);

  const result = await TranscriptSegment.deleteMany({ roomId });
  return { deletedCount: result.deletedCount || 0 };
}

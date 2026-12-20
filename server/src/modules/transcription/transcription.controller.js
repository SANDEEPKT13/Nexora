import multer from 'multer';
import { AppError } from '../../utils/AppError.js';
import { requireRoomMembership } from '../rooms/rooms.service.js';
import { roomChannelName } from '../../sockets/channels.js';
import {
  getRoomConsent,
  recordConsentDecision,
} from './consent.service.js';
import {
  deleteRoomTranscripts,
  ingestAudioChunk,
  listTranscriptSegments,
} from './transcription.service.js';

export function createAudioUploadMiddleware(config) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.MAX_AUDIO_CHUNK_BYTES,
      files: 1,
    },
  });

  return function handleAudioChunk(req, res, next) {
    upload.single('audio')(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return next(
          new AppError(
            413,
            'AUDIO_CHUNK_TOO_LARGE',
            `Audio chunk exceeds ${config.MAX_AUDIO_CHUNK_MB} MB limit`
          )
        );
      }
      return next(new AppError(400, 'AUDIO_UPLOAD_ERROR', err.message));
    });
  };
}

export function createTranscriptionController(config, aiClient) {
  return {
    async guardMembership(req, _res, next) {
      try {
        await requireRoomMembership(req.params.roomId, req.user._id);
        return next();
      } catch (err) {
        return next(err);
      }
    },

    async getConsent(req, res, next) {
      try {
        const consent = await getRoomConsent(req.params.roomId, req.user, config);
        return res.status(200).json({ consent });
      } catch (err) {
        return next(err);
      }
    },

    async setConsent(req, res, next) {
      try {
        const consent = await recordConsentDecision({
          roomId: req.params.roomId,
          user: req.user,
          decision: req.body.decision,
          config,
        });

        const syncedPerm = consent.syncedAiQuestionPermission || null;
        if (syncedPerm) {
          delete consent.syncedAiQuestionPermission;
        }

        const io = req.app.locals.io;
        if (io) {
          io.to(roomChannelName(req.params.roomId)).emit('consent:updated', {
            roomId: req.params.roomId,
            consent,
          });
          if (syncedPerm) {
            io.to(roomChannelName(req.params.roomId)).emit('ai:permission-updated', {
              roomId: req.params.roomId,
              aiQuestionPermission: syncedPerm,
            });
          }
        }

        return res.status(200).json({
          consent,
          ...(syncedPerm ? { aiQuestionPermission: syncedPerm } : {}),
        });
      } catch (err) {
        return next(err);
      }
    },

    async uploadChunk(req, res, next) {
      try {
        const result = await ingestAudioChunk({
          roomId: req.params.roomId,
          user: req.user,
          rawFile: req.file,
          rawMeta: req.body,
          config,
          aiClient,
        });

        const io = req.app.locals.io;
        if (
          io &&
          !result.duplicate &&
          !result.discarded &&
          result.segment &&
          result.segment.status !== 'silence'
        ) {
          io.to(roomChannelName(req.params.roomId)).emit('transcript:segment', {
            roomId: req.params.roomId,
            segment: result.segment,
          });
        }

        return res.status(result.discarded ? 202 : 200).json(result);
      } catch (err) {
        return next(err);
      }
    },

    async listTranscript(req, res, next) {
      try {
        const limit = req.query.limit ? Number(req.query.limit) : 200;
        const skip = req.query.skip ? Number(req.query.skip) : 0;
        const segments = await listTranscriptSegments(req.params.roomId, req.user, {
          limit,
          skip,
        });
        return res.status(200).json({
          segments,
          pagination: { limit: Math.max(1, Math.min(500, limit || 200)), skip: Math.max(0, skip || 0), returned: segments.length },
        });
      } catch (err) {
        return next(err);
      }
    },

    async deleteTranscript(req, res, next) {
      try {
        const result = await deleteRoomTranscripts(req.params.roomId, req.user);
        const io = req.app.locals.io;
        if (io) {
          io.to(roomChannelName(req.params.roomId)).emit('transcript:deleted', {
            roomId: req.params.roomId,
            deletedCount: result.deletedCount,
          });
        }
        return res.status(200).json(result);
      } catch (err) {
        return next(err);
      }
    },
  };
}

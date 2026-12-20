import multer from 'multer';
import { AppError } from '../../utils/AppError.js';
import { requireRoomMembership } from '../rooms/rooms.service.js';
import { markRoomQuestionSetsStale } from '../questions/questions.service.js';
import { roomChannelName } from '../../sockets/channels.js';
import {
  deleteAuthorizedFile,
  getActiveResumeExtractedText,
  getAuthorizedFileDownload,
  listRoomFiles,
  parseActiveResume,
  uploadCandidateResume,
  uploadSharedFile,
} from './files.service.js';

/**
 * Builds a Multer middleware storing uploaded bytes strictly in memory up to
 * MAX_UPLOAD_SIZE_BYTES so content validation happens before touching disk.
 */
export function createUploadMiddleware(config) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.MAX_UPLOAD_SIZE_BYTES,
      files: 1,
    },
  });

  return function handleSingleFileUpload(req, res, next) {
    upload.single('file')(req, res, (err) => {
      if (!err) return next();

      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(
            new AppError(
              413,
              'FILE_TOO_LARGE',
              `File exceeds the maximum allowed size of ${config.MAX_UPLOAD_SIZE_MB} MB`
            )
          );
        }
        return next(new AppError(400, 'UPLOAD_ERROR', err.message));
      }

      return next(err);
    });
  };
}

export function createFilesController(config, storage, aiClient) {
  return {
    // Authorization guard executed BEFORE Multer parses multipart data so
    // non-members cannot force the server to buffer untrusted bytes.
    async guardMembership(req, _res, next) {
      try {
        await requireRoomMembership(req.params.roomId, req.user._id);
        return next();
      } catch (err) {
        return next(err);
      }
    },

    async uploadShared(req, res, next) {
      try {
        const result = await uploadSharedFile({
          roomId: req.params.roomId,
          user: req.user,
          rawFile: req.file,
          config,
          storage,
        });

        const io = req.app.locals.io;
        if (io) {
          // Metadata only over Socket.io — never binary file bytes.
          io.to(roomChannelName(req.params.roomId)).emit('file:shared', {
            roomId: req.params.roomId,
            file: result.file,
          });
          io.to(roomChannelName(req.params.roomId)).emit('chat:message', result.message);
        }

        return res.status(201).json(result);
      } catch (err) {
        return next(err);
      }
    },

    async uploadResume(req, res, next) {
      try {
        const resume = await uploadCandidateResume({
          roomId: req.params.roomId,
          user: req.user,
          rawFile: req.file,
          config,
          storage,
        });

        const io = req.app.locals.io;
        await markRoomQuestionSetsStale(req.params.roomId, io);
        if (io) {
          io.to(roomChannelName(req.params.roomId)).emit('file:resume-updated', {
            roomId: req.params.roomId,
            activeResume: resume,
          });
        }

        return res.status(201).json({ activeResume: resume });
      } catch (err) {
        return next(err);
      }
    },

    async list(req, res, next) {
      try {
        const data = await listRoomFiles(req.params.roomId, req.user);
        return res.status(200).json(data);
      } catch (err) {
        return next(err);
      }
    },

    async download(req, res, next) {
      try {
        const { stream, originalName, mimeType, sizeBytes } =
          await getAuthorizedFileDownload({
            roomId: req.params.roomId,
            fileId: req.params.fileId,
            user: req.user,
            storage,
          });

        // Hardened download headers prevent inline script execution / MIME sniffing.
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Content-Length', String(sizeBytes));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${originalName.replace(/"/g, '')}"`
        );

        stream.on('error', () => {
          if (!res.headersSent) {
            res.status(500).json({
              error: { code: 'DOWNLOAD_FAILED', message: 'Failed to read file' },
            });
          } else {
            res.destroy();
          }
        });

        return stream.pipe(res);
      } catch (err) {
        return next(err);
      }
    },

    async remove(req, res, next) {
      try {
        const result = await deleteAuthorizedFile({
          roomId: req.params.roomId,
          fileId: req.params.fileId,
          user: req.user,
          storage,
        });

        const io = req.app.locals.io;
        if (result.purpose === 'resume') {
          await markRoomQuestionSetsStale(req.params.roomId, io);
        }
        if (io) {
          io.to(roomChannelName(req.params.roomId)).emit('file:deleted', {
            roomId: req.params.roomId,
            fileId: result.deletedFileId,
            purpose: result.purpose,
          });
        }

        return res.status(200).json(result);
      } catch (err) {
        return next(err);
      }
    },

    async parseResume(req, res, next) {
      try {
        const io = req.app.locals.io;
        const result = await parseActiveResume({
          roomId: req.params.roomId,
          user: req.user,
          storage,
          aiClient,
          onStatusChange(activeResume) {
            if (io) {
              // Broadcast metadata & status only — never raw extracted resume text.
              io.to(roomChannelName(req.params.roomId)).emit('file:resume-updated', {
                roomId: req.params.roomId,
                activeResume,
              });
            }
          },
        });

        if (!result.stale && result.activeResume?.resumeParsing?.status === 'completed') {
          await markRoomQuestionSetsStale(req.params.roomId, io);
        }

        return res.status(200).json(result);
      } catch (err) {
        return next(err);
      }
    },

    async getExtractedResume(req, res, next) {
      try {
        const result = await getActiveResumeExtractedText({
          roomId: req.params.roomId,
          user: req.user,
        });
        return res.status(200).json(result);
      } catch (err) {
        return next(err);
      }
    },
  };
}

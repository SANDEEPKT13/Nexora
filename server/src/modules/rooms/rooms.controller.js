import {
  createRoom,
  endInterview,
  getRoomForMember,
  getRoomMessages,
  joinRoomByInviteCode,
  listUserRooms,
  requireRoomMembership,
  updateRoomPreparation,
} from './rooms.service.js';
import { messagesQuerySchema } from './rooms.validation.js';
import { AppError } from '../../utils/AppError.js';
import { buildIceServers } from '../../utils/iceConfig.js';
import { roomChannelName } from '../../sockets/channels.js';
import { markRoomQuestionSetsStale } from '../questions/questions.service.js';
import { stopConsentSessionOnRoomEnd } from '../transcription/consent.service.js';

export function createRoomsController(config) {
  return {
    async create(req, res, next) {
      try {
        const room = await createRoom(req.body, req.user);
        return res.status(201).json({ room });
      } catch (err) {
        return next(err);
      }
    },

    async list(req, res, next) {
      try {
        const page = req.query.page ? Number(req.query.page) : 1;
        const limit = req.query.limit ? Number(req.query.limit) : 50;
        const rooms = await listUserRooms(req.user, { page, limit });
        return res.status(200).json({
          rooms,
          pagination: {
            page: Math.max(1, page || 1),
            limit: Math.max(1, Math.min(100, limit || 50)),
            returned: rooms.length,
          },
        });
      } catch (err) {
        return next(err);
      }
    },

    async join(req, res, next) {
      try {
        const { room, newlyJoined } = await joinRoomByInviteCode(
          req.body.inviteCode,
          req.user
        );

        // Notify an already-waiting interviewer in real time when the candidate joins.
        const io = req.app.locals.io;
        if (newlyJoined && io) {
          io.to(roomChannelName(room.id)).emit('room:updated', {
            roomId: room.id,
            status: room.status,
            participants: room.participants,
            participantCount: room.participantCount,
          });
        }

        return res.status(200).json({ room, newlyJoined });
      } catch (err) {
        return next(err);
      }
    },

    async getById(req, res, next) {
      try {
        const room = await getRoomForMember(req.params.roomId, req.user);
        return res.status(200).json({ room });
      } catch (err) {
        return next(err);
      }
    },

    async listMessages(req, res, next) {
      try {
        const parsed = messagesQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          return next(
            new AppError(400, 'VALIDATION_ERROR', 'Invalid messages query parameters')
          );
        }

        const messages = await getRoomMessages(
          req.params.roomId,
          req.user,
          parsed.data.limit
        );
        return res.status(200).json({ messages });
      } catch (err) {
        return next(err);
      }
    },

    async end(req, res, next) {
      try {
        const room = await endInterview(req.params.roomId, req.user);
        const stoppedConsent = await stopConsentSessionOnRoomEnd(
          req.params.roomId,
          req.user._id,
          config
        );

        const io = req.app.locals.io;
        if (io) {
          if (stoppedConsent) {
            io.to(roomChannelName(room.id)).emit('consent:updated', {
              roomId: room.id,
              consent: stoppedConsent,
            });
          }
          io.to(roomChannelName(room.id)).emit('room:ended', {
            roomId: room.id,
            status: room.status,
            endedAt: room.endedAt,
          });
        }

        return res.status(200).json({ room });
      } catch (err) {
        return next(err);
      }
    },

    async getIceServers(req, res, next) {
      try {
        await requireRoomMembership(req.params.roomId, req.user._id);
        const iceConfig = buildIceServers(config, req.user._id);
        return res.status(200).json(iceConfig);
      } catch (err) {
        return next(err);
      }
    },

    async updatePreparation(req, res, next) {
      try {
        const result = await updateRoomPreparation(
          req.params.roomId,
          req.user,
          req.body
        );

        const io = req.app.locals.io;
        await markRoomQuestionSetsStale(result.roomId, io);
        if (io) {
          io.to(roomChannelName(result.roomId)).emit('room:preparation-updated', {
            roomId: result.roomId,
            preparation: result.preparation,
          });
        }

        return res.status(200).json(result);
      } catch (err) {
        return next(err);
      }
    },
  };
}

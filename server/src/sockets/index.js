import { Server } from 'socket.io';
import mongoose from 'mongoose';
import { z } from 'zod';
import { InterviewRoom } from '../models/interviewRoom.model.js';
import { RoomMembership } from '../models/roomMembership.model.js';
import { Message } from '../models/message.model.js';
import { serializeMessage } from '../modules/rooms/rooms.service.js';
import { createSocketAuthMiddleware } from './socketAuth.js';
import { createPresenceStore } from './presenceStore.js';
import { createSocketRateLimiter } from './socketRateLimit.js';
import { interviewerChannelName, roomChannelName } from './channels.js';

const objectIdSchema = z
  .string()
  .refine((val) => mongoose.Types.ObjectId.isValid(val), 'Invalid room ID');

const roomJoinSchema = z.object({ roomId: objectIdSchema });
const typingSchema = z.object({
  roomId: objectIdSchema,
  isTyping: z.boolean(),
});
const chatSendSchema = z.object({
  roomId: objectIdSchema,
  content: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty')
    .max(2000, 'Message must be at most 2000 characters'),
  clientMessageId: z.string().trim().min(1).max(100),
});

// Strict WebRTC signaling schemas — never log SDP or ICE payloads.
const sdpOfferSchema = z.object({
  roomId: objectIdSchema,
  sdp: z.object({
    type: z.literal('offer'),
    sdp: z.string().min(1).max(64000),
  }),
});

const sdpAnswerSchema = z.object({
  roomId: objectIdSchema,
  sdp: z.object({
    type: z.literal('answer'),
    sdp: z.string().min(1).max(64000),
  }),
});

const iceCandidateSchema = z.object({
  roomId: objectIdSchema,
  candidate: z.object({
    candidate: z.string().max(4000),
    sdpMid: z.string().max(64).nullable().optional(),
    sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
  }),
});

const mediaStateSchema = z.object({
  roomId: objectIdSchema,
  audioEnabled: z.boolean(),
  videoEnabled: z.boolean(),
  screenSharing: z.boolean(),
});

function ack(callback, payload) {
  if (typeof callback === 'function') {
    callback(payload);
  }
}

/**
 * Helper for future AI copilot modules (Modules 7–9) to emit private events
 * strictly to verified interviewers inside a room.
 */
export function emitToInterviewers(io, roomId, event, payload) {
  io.to(interviewerChannelName(roomId)).emit(event, payload);
}

/**
 * Attaches an authenticated Socket.io server to the existing Express HTTP server.
 * All room membership checks and role assignments are verified against MongoDB.
 */
export function createSocketServer(httpServer, config) {
  const io = new Server(httpServer, {
    cors: {
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (config.CLIENT_ORIGINS.includes(origin)) return callback(null, true);
        return callback(new Error('Origin not allowed by Socket.io CORS'));
      },
      credentials: true,
    },
    maxHttpBufferSize: 1e5, // 100 KB ceiling for chat/signaling payloads
  });

  const presence = createPresenceStore();
  const rateLimiter = createSocketRateLimiter();
  // Tracks latest mic/cam/screen-share status per room for reconnecting peers.
  const mediaStatesByRoom = new Map();

  const getRoomMediaStates = (roomId) => {
    const roomMap = mediaStatesByRoom.get(roomId);
    return roomMap ? Object.fromEntries(roomMap.entries()) : {};
  };

  const setRoomMediaState = (roomId, userId, state) => {
    if (!mediaStatesByRoom.has(roomId)) {
      mediaStatesByRoom.set(roomId, new Map());
    }
    mediaStatesByRoom.get(roomId).set(userId, state);
  };

  const clearRoomMediaState = (roomId, userId) => {
    const roomMap = mediaStatesByRoom.get(roomId);
    if (!roomMap) return;
    roomMap.delete(userId);
    if (roomMap.size === 0) {
      mediaStatesByRoom.delete(roomId);
    }
  };

  const verifyJoinedActiveRoom = async (socket, roomId) => {
    const role = socket.data.roomRoles.get(roomId);
    if (!role) {
      return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'Join the room first' } };
    }

    const room = await InterviewRoom.findById(roomId).select('status').lean();
    if (!room) {
      return { ok: false, error: { code: 'ROOM_NOT_FOUND', message: 'Interview room not found' } };
    }
    if (room.status === 'completed') {
      return { ok: false, error: { code: 'ROOM_COMPLETED', message: 'This interview has ended' } };
    }

    return { ok: true, role };
  };

  io.use(createSocketAuthMiddleware(config));

  io.on('connection', (socket) => {
    const user = socket.data.user;

    socket.on('room:join', async (rawPayload, callback) => {
      if (!rateLimiter.allow(`${socket.id}:join`, { maxEvents: 12, windowMs: 10000 })) {
        return ack(callback, {
          ok: false,
          error: { code: 'RATE_LIMITED', message: 'Too many room join attempts' },
        });
      }

      const parsed = roomJoinSchema.safeParse(rawPayload);
      if (!parsed.success) {
        return ack(callback, {
          ok: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid room ID' },
        });
      }

      try {
        const { roomId } = parsed.data;
        const [room, membership] = await Promise.all([
          InterviewRoom.findById(roomId).lean(),
          RoomMembership.findOne({ roomId, userId: user.id }).lean(),
        ]);

        if (!room) {
          return ack(callback, {
            ok: false,
            error: { code: 'ROOM_NOT_FOUND', message: 'Interview room not found' },
          });
        }

        if (!membership) {
          return ack(callback, {
            ok: false,
            error: { code: 'NOT_ROOM_MEMBER', message: 'Access denied to this room' },
          });
        }

        await socket.join(roomChannelName(roomId));
        socket.data.roomRoles.set(roomId, membership.role);

        // Backend-enforced isolation: ONLY verified interviewers enter the copilot channel.
        if (membership.role === 'interviewer') {
          await socket.join(interviewerChannelName(roomId));
        }

        const onlineUserIds = presence.add(roomId, user.id, socket.id);

        io.to(roomChannelName(roomId)).emit('presence:update', {
          roomId,
          onlineUserIds,
        });

        return ack(callback, {
          ok: true,
          role: membership.role,
          roomStatus: room.status,
          onlineUserIds,
          mediaStates: getRoomMediaStates(roomId),
          interviewerChannelJoined: membership.role === 'interviewer',
        });
      } catch {
        return ack(callback, {
          ok: false,
          error: { code: 'INTERNAL_ERROR', message: 'Failed to join room' },
        });
      }
    });

    socket.on('room:leave', async (rawPayload, callback) => {
      const parsed = roomJoinSchema.safeParse(rawPayload);
      if (!parsed.success) {
        return ack(callback, { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid room ID' } });
      }

      const { roomId } = parsed.data;
      await socket.leave(roomChannelName(roomId));
      await socket.leave(interviewerChannelName(roomId));
      socket.data.roomRoles.delete(roomId);

      const onlineUserIds = presence.remove(roomId, user.id, socket.id);
      if (!onlineUserIds.includes(user.id)) {
        clearRoomMediaState(roomId, user.id);
        socket.to(roomChannelName(roomId)).emit('webrtc:peer-left', {
          roomId,
          userId: user.id,
        });
      }
      io.to(roomChannelName(roomId)).emit('presence:update', {
        roomId,
        onlineUserIds,
      });

      return ack(callback, { ok: true });
    });

    socket.on('chat:send', async (rawPayload, callback) => {
      if (!rateLimiter.allow(`${socket.id}:chat`, { maxEvents: 15, windowMs: 5000 })) {
        return ack(callback, {
          ok: false,
          error: { code: 'RATE_LIMITED', message: 'Sending messages too quickly' },
        });
      }

      const parsed = chatSendSchema.safeParse(rawPayload);
      if (!parsed.success) {
        return ack(callback, {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid message payload',
          },
        });
      }

      try {
        const { roomId, content, clientMessageId } = parsed.data;
        const role = socket.data.roomRoles.get(roomId);

        // Prevent cross-room injection: socket must have joined & verified membership first.
        if (!role) {
          return ack(callback, {
            ok: false,
            error: { code: 'NOT_IN_ROOM', message: 'Join the room before sending messages' },
          });
        }

        const room = await InterviewRoom.findById(roomId).select('status').lean();
        if (!room) {
          return ack(callback, {
            ok: false,
            error: { code: 'ROOM_NOT_FOUND', message: 'Interview room not found' },
          });
        }
        if (room.status === 'completed') {
          return ack(callback, {
            ok: false,
            error: { code: 'ROOM_COMPLETED', message: 'This interview has ended' },
          });
        }

        let created;
        let isDuplicate = false;

        try {
          created = await Message.create({
            roomId,
            senderId: user.id,
            senderRole: role,
            clientMessageId,
            content,
          });
        } catch (err) {
          // Idempotent retry: return the existing message without re-broadcasting a duplicate.
          if (err?.code === 11000) {
            created = await Message.findOne({
              roomId,
              senderId: user.id,
              clientMessageId,
            }).lean();
            isDuplicate = true;
          } else {
            throw err;
          }
        }

        const payload = serializeMessage({
          ...(created.toObject ? created.toObject() : created),
          senderId: { _id: user.id, name: user.name },
        });

        if (!isDuplicate) {
          io.to(roomChannelName(roomId)).emit('chat:message', payload);
        }

        return ack(callback, { ok: true, duplicate: isDuplicate, message: payload });
      } catch {
        return ack(callback, {
          ok: false,
          error: { code: 'INTERNAL_ERROR', message: 'Failed to send message' },
        });
      }
    });

    socket.on('chat:typing', (rawPayload) => {
      if (!rateLimiter.allow(`${socket.id}:typing`, { maxEvents: 12, windowMs: 5000 })) {
        return;
      }

      const parsed = typingSchema.safeParse(rawPayload);
      if (!parsed.success) return;

      const { roomId, isTyping } = parsed.data;
      const role = socket.data.roomRoles.get(roomId);
      if (!role) return;

      // Broadcast only to the other participant inside the same authorized room.
      socket.to(roomChannelName(roomId)).emit('chat:typing', {
        roomId,
        userId: user.id,
        userName: user.name,
        role,
        isTyping,
      });
    });

    // --- WebRTC Peer-to-Peer Signaling (media NEVER passes through Express) ---

    socket.on('webrtc:ready', async (rawPayload, callback) => {
      if (!rateLimiter.allow(`${socket.id}:rtc_ready`, { maxEvents: 15, windowMs: 10000 })) {
        return ack(callback, { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many ready signals' } });
      }
      const parsed = roomJoinSchema.safeParse(rawPayload);
      if (!parsed.success) {
        return ack(callback, { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid room ID' } });
      }

      try {
        const check = await verifyJoinedActiveRoom(socket, parsed.data.roomId);
        if (!check.ok) return ack(callback, check);

        socket.to(roomChannelName(parsed.data.roomId)).emit('webrtc:ready', {
          roomId: parsed.data.roomId,
          fromUserId: user.id,
          fromRole: check.role,
        });
        return ack(callback, { ok: true });
      } catch {
        return ack(callback, { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Signaling error' } });
      }
    });

    socket.on('webrtc:offer', async (rawPayload, callback) => {
      if (!rateLimiter.allow(`${socket.id}:rtc_sdp`, { maxEvents: 25, windowMs: 10000 })) {
        return ack(callback, { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many signaling messages' } });
      }
      const parsed = sdpOfferSchema.safeParse(rawPayload);
      if (!parsed.success) {
        return ack(callback, { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid offer payload' } });
      }

      try {
        const check = await verifyJoinedActiveRoom(socket, parsed.data.roomId);
        if (!check.ok) return ack(callback, check);

        // Relay SDP strictly to the peer in the same authorized room without logging it.
        socket.to(roomChannelName(parsed.data.roomId)).emit('webrtc:offer', {
          roomId: parsed.data.roomId,
          fromUserId: user.id,
          fromRole: check.role,
          sdp: parsed.data.sdp,
        });
        return ack(callback, { ok: true });
      } catch {
        return ack(callback, { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Signaling error' } });
      }
    });

    socket.on('webrtc:answer', async (rawPayload, callback) => {
      if (!rateLimiter.allow(`${socket.id}:rtc_sdp`, { maxEvents: 25, windowMs: 10000 })) {
        return ack(callback, { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many signaling messages' } });
      }
      const parsed = sdpAnswerSchema.safeParse(rawPayload);
      if (!parsed.success) {
        return ack(callback, { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid answer payload' } });
      }

      try {
        const check = await verifyJoinedActiveRoom(socket, parsed.data.roomId);
        if (!check.ok) return ack(callback, check);

        socket.to(roomChannelName(parsed.data.roomId)).emit('webrtc:answer', {
          roomId: parsed.data.roomId,
          fromUserId: user.id,
          fromRole: check.role,
          sdp: parsed.data.sdp,
        });
        return ack(callback, { ok: true });
      } catch {
        return ack(callback, { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Signaling error' } });
      }
    });

    socket.on('webrtc:ice-candidate', async (rawPayload, callback) => {
      if (!rateLimiter.allow(`${socket.id}:rtc_ice`, { maxEvents: 150, windowMs: 10000 })) {
        return ack(callback, { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many ICE candidates' } });
      }
      const parsed = iceCandidateSchema.safeParse(rawPayload);
      if (!parsed.success) {
        return ack(callback, { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid ICE candidate payload' } });
      }

      try {
        const check = await verifyJoinedActiveRoom(socket, parsed.data.roomId);
        if (!check.ok) return ack(callback, check);

        socket.to(roomChannelName(parsed.data.roomId)).emit('webrtc:ice-candidate', {
          roomId: parsed.data.roomId,
          fromUserId: user.id,
          fromRole: check.role,
          candidate: parsed.data.candidate,
        });
        return ack(callback, { ok: true });
      } catch {
        return ack(callback, { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Signaling error' } });
      }
    });

    socket.on('webrtc:leave', (rawPayload) => {
      const parsed = roomJoinSchema.safeParse(rawPayload);
      if (!parsed.success) return;
      const role = socket.data.roomRoles.get(parsed.data.roomId);
      if (!role) return;

      clearRoomMediaState(parsed.data.roomId, user.id);
      socket.to(roomChannelName(parsed.data.roomId)).emit('webrtc:peer-left', {
        roomId: parsed.data.roomId,
        userId: user.id,
      });
    });

    socket.on('media:state', (rawPayload) => {
      if (!rateLimiter.allow(`${socket.id}:media`, { maxEvents: 25, windowMs: 5000 })) {
        return;
      }
      const parsed = mediaStateSchema.safeParse(rawPayload);
      if (!parsed.success) return;

      const { roomId, audioEnabled, videoEnabled, screenSharing } = parsed.data;
      const role = socket.data.roomRoles.get(roomId);
      if (!role) return;

      const state = { audioEnabled, videoEnabled, screenSharing };
      setRoomMediaState(roomId, user.id, state);
      socket.to(roomChannelName(roomId)).emit('media:state', {
        roomId,
        userId: user.id,
        role,
        ...state,
      });
    });

    // Guarded placeholder for future interviewer-only AI copilot requests (Modules 7–9).
    socket.on('copilot:subscribe-check', (rawPayload, callback) => {
      const parsed = roomJoinSchema.safeParse(rawPayload);
      if (!parsed.success) {
        return ack(callback, {
          ok: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid room ID' },
        });
      }

      const role = socket.data.roomRoles.get(parsed.data.roomId);
      if (role !== 'interviewer') {
        return ack(callback, {
          ok: false,
          error: {
            code: 'INTERVIEWER_ONLY',
            message: 'Interviewer access required for AI copilot channel',
          },
        });
      }

      return ack(callback, { ok: true, channel: 'interviewer' });
    });

    socket.on('disconnecting', () => {
      for (const roomId of socket.data.roomRoles.keys()) {
        const onlineUserIds = presence.remove(roomId, user.id, socket.id);
        if (!onlineUserIds.includes(user.id)) {
          clearRoomMediaState(roomId, user.id);
          io.to(roomChannelName(roomId)).emit('webrtc:peer-left', {
            roomId,
            userId: user.id,
          });
        }
        io.to(roomChannelName(roomId)).emit('presence:update', {
          roomId,
          onlineUserIds,
        });
      }
      rateLimiter.clearPrefix(`${socket.id}:`);
    });
  });

  return io;
}

import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { InterviewRoom } from '../../models/interviewRoom.model.js';
import { RoomMembership } from '../../models/roomMembership.model.js';
import { Message } from '../../models/message.model.js';
import { InterviewReport } from '../../models/interviewReport.model.js';
import { AppError } from '../../utils/AppError.js';

// Unambiguous alphabet (excludes 0/O and 1/I/L) for readable shareable codes.
const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generateInviteCode() {
  const bytes = crypto.randomBytes(8);
  let chars = '';
  for (let i = 0; i < 8; i += 1) {
    chars += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
  }
  return `NX-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

function assertValidObjectId(id, label = 'room ID') {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(400, 'INVALID_ID', `Invalid ${label}`);
  }
}

function serializeParticipant(membership) {
  const user = membership.userId;
  return {
    userId: String(user._id || user),
    name: user.name || 'Participant',
    email: user.email || undefined,
    role: membership.role,
    joinedAt: membership.joinedAt,
  };
}

/**
 * Shapes room payloads according to the caller's per-room role.
 * Security boundary: only the interviewer receives the private `inviteCode`
 * so candidates cannot redistribute room invitations.
 */
function serializeRoom(room, myRole, memberships = []) {
  return {
    id: String(room._id),
    title: room.title,
    jobRole: room.jobRole,
    status: room.status,
    maxParticipants: room.maxParticipants,
    myRole,
    ...(myRole === 'interviewer' ? { inviteCode: room.inviteCode } : {}),
    activeResumeFileId: room.activeResumeFileId ? String(room.activeResumeFileId) : null,
    prepVersion: room.prepVersion || 1,
    aiQuestionPermission: {
      status: room.aiQuestionPermission?.status || 'pending',
      updatedAt: room.aiQuestionPermission?.updatedAt || null,
    },
    preparation: {
      candidateExperienceLevel: room.preparation?.candidateExperienceLevel || '',
      candidateSkills: room.preparation?.candidateSkills || [],
      candidateSummary: room.preparation?.candidateSummary || '',
      jobDescription: room.preparation?.jobDescription || '',
      updatedAt: room.preparation?.updatedAt || null,
    },
    participants: memberships.map(serializeParticipant),
    participantCount: memberships.length,
    startedAt: room.startedAt,
    endedAt: room.endedAt,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  };
}

export function serializeMessage(message) {
  const sender = message.senderId;
  const rawFile = message.fileId;
  const file =
    rawFile && typeof rawFile === 'object' && rawFile._id
      ? {
          id: String(rawFile._id),
          roomId: String(rawFile.roomId || message.roomId),
          uploadedBy: String(rawFile.uploadedBy?._id || rawFile.uploadedBy || sender._id || sender),
          uploaderName: rawFile.uploadedBy?.name || sender.name || 'Participant',
          uploaderRole: rawFile.uploaderRole || message.senderRole,
          purpose: rawFile.purpose || 'shared',
          originalName: rawFile.originalName,
          mimeType: rawFile.mimeType,
          extension: rawFile.extension,
          sizeBytes: rawFile.sizeBytes,
          uploadedAt: rawFile.uploadedAt,
        }
      : null;

  return {
    id: String(message._id),
    roomId: String(message.roomId),
    senderId: String(sender._id || sender),
    senderName: sender.name || 'Participant',
    senderRole: message.senderRole,
    clientMessageId: message.clientMessageId,
    content: message.content,
    messageType: message.messageType || 'text',
    fileId: rawFile ? String(rawFile._id || rawFile) : null,
    file,
    createdAt: message.createdAt,
  };
}

async function loadRoomMemberships(roomId) {
  return RoomMembership.find({ roomId })
    .populate('userId', 'name email')
    .sort({ joinedAt: 1 })
    .lean();
}

export async function requireRoomMembership(roomId, userId) {
  assertValidObjectId(roomId);
  const membership = await RoomMembership.findOne({ roomId, userId }).lean();
  if (!membership) {
    throw new AppError(403, 'NOT_ROOM_MEMBER', 'You do not have access to this interview room');
  }
  return membership;
}

/**
 * Creates a private room in `waiting` state and assigns the creator as `interviewer`.
 */
export async function createRoom({ title, jobRole }, user) {
  let room = null;

  // Retry a few times in the unlikely event of an inviteCode collision.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      room = await InterviewRoom.create({
        title,
        jobRole,
        inviteCode: generateInviteCode(),
        createdBy: user._id,
        status: 'waiting',
      });
      break;
    } catch (err) {
      if (err?.code === 11000 && attempt < 4) continue;
      throw err;
    }
  }

  await RoomMembership.create({
    roomId: room._id,
    userId: user._id,
    role: 'interviewer',
  });

  const memberships = await loadRoomMemberships(room._id);
  return serializeRoom(room, 'interviewer', memberships);
}

/**
 * Joins a private room via invitation code.
 *
 * Guarantees:
 * - Already-joined interviewer or candidate joins idempotently (no duplicate membership).
 * - Atomic `findOneAndUpdate` on `candidateId: null` enforces the 2-participant cap
 *   even under concurrent join races without requiring replica-set transactions.
 */
export async function joinRoomByInviteCode(inviteCode, user) {
  const normalizedCode = inviteCode.trim().toUpperCase();
  const room = await InterviewRoom.findOne({ inviteCode: normalizedCode });

  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Invalid invitation code');
  }

  const userIdStr = String(user._id);
  const isCreator = String(room.createdBy) === userIdStr;
  const isAssignedCandidate = room.candidateId && String(room.candidateId) === userIdStr;

  // Existing members can re-enter idempotently (even to view completed history).
  if (isCreator || isAssignedCandidate) {
    const existingMembership = await RoomMembership.findOne({
      roomId: room._id,
      userId: user._id,
    }).lean();
    const role = existingMembership?.role || (isCreator ? 'interviewer' : 'candidate');
    const memberships = await loadRoomMemberships(room._id);
    return {
      room: serializeRoom(room, role, memberships),
      newlyJoined: false,
    };
  }

  if (room.status === 'completed') {
    throw new AppError(409, 'ROOM_COMPLETED', 'This interview has already ended');
  }

  // Atomic seat claim: only one concurrent caller can transition candidateId from null.
  const claimedRoom = await InterviewRoom.findOneAndUpdate(
    {
      _id: room._id,
      status: { $ne: 'completed' },
      candidateId: null,
      createdBy: { $ne: user._id },
    },
    {
      $set: {
        candidateId: user._id,
        status: 'active',
        startedAt: room.startedAt || new Date(),
      },
    },
    { returnDocument: 'after' }
  );

  if (!claimedRoom) {
    const latest = await InterviewRoom.findById(room._id).lean();
    if (latest?.status === 'completed') {
      throw new AppError(409, 'ROOM_COMPLETED', 'This interview has already ended');
    }
    throw new AppError(409, 'ROOM_FULL', 'This interview room already has two participants');
  }

  try {
    await RoomMembership.create({
      roomId: claimedRoom._id,
      userId: user._id,
      role: 'candidate',
    });
  } catch (err) {
    // Handle unexpected duplicate membership errors without stranding the seat.
    if (err?.code !== 11000) {
      await InterviewRoom.updateOne(
        { _id: claimedRoom._id, candidateId: user._id },
        { $set: { candidateId: null, status: 'waiting', startedAt: null } }
      );
      throw err;
    }
  }

  const memberships = await loadRoomMemberships(claimedRoom._id);
  return {
    room: serializeRoom(claimedRoom, 'candidate', memberships),
    newlyJoined: true,
  };
}

export async function listUserRooms(user, { page = 1, limit = 50 } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const safePage = Math.max(1, Number(page) || 1);
  const skip = (safePage - 1) * safeLimit;

  const myMemberships = await RoomMembership.find({ userId: user._id })
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(safeLimit)
    .lean();

  if (myMemberships.length === 0) return [];

  const roomIds = myMemberships.map((m) => m.roomId);
  const roleByRoomId = new Map(myMemberships.map((m) => [String(m.roomId), m.role]));

  const [rooms, allMemberships, allReports] = await Promise.all([
    InterviewRoom.find({ _id: { $in: roomIds } }).sort({ createdAt: -1 }).lean(),
    RoomMembership.find({ roomId: { $in: roomIds } })
      .populate('userId', 'name email')
      .sort({ joinedAt: 1 })
      .lean(),
    InterviewReport.find({ roomId: { $in: roomIds } })
      .select('roomId version status')
      .sort({ version: -1 })
      .lean(),
  ]);

  const latestReportByRoomId = new Map();
  const publishedByRoomId = new Map();
  for (const rep of allReports) {
    const key = String(rep.roomId);
    if (!latestReportByRoomId.has(key)) latestReportByRoomId.set(key, rep.status);
    if (rep.status === 'published' && !publishedByRoomId.has(key)) {
      publishedByRoomId.set(key, 'published');
    }
  }

  const membersByRoomId = new Map();
  for (const membership of allMemberships) {
    const key = String(membership.roomId);
    if (!membersByRoomId.has(key)) membersByRoomId.set(key, []);
    membersByRoomId.get(key).push(membership);
  }

  return rooms.map((room) => {
    const key = String(room._id);
    const myRole = roleByRoomId.get(key);
    // Candidates ONLY see 'published' or 'none' (never draft/approved/generating/failed).
    const reportStatus =
      myRole === 'interviewer'
        ? latestReportByRoomId.get(key) || 'none'
        : publishedByRoomId.get(key) || 'none';
    return {
      ...serializeRoom(room, myRole, membersByRoomId.get(key) || []),
      reportStatus,
    };
  });
}

export async function getRoomForMember(roomId, user) {
  assertValidObjectId(roomId);
  const room = await InterviewRoom.findById(roomId).lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }

  const membership = await requireRoomMembership(roomId, user._id);
  const memberships = await loadRoomMemberships(roomId);
  return serializeRoom(room, membership.role, memberships);
}

export async function getRoomMessages(roomId, user, limit = 100) {
  assertValidObjectId(roomId);
  const roomExists = await InterviewRoom.exists({ _id: roomId });
  if (!roomExists) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }

  await requireRoomMembership(roomId, user._id);

  // Fetch the latest `limit` messages then reverse to chronological order for display.
  const messages = await Message.find({ roomId })
    .populate('senderId', 'name')
    .populate('fileId', 'roomId uploadedBy uploaderRole purpose originalName mimeType extension sizeBytes uploadedAt')
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .lean();

  return messages.reverse().map(serializeMessage);
}

/**
 * Updates persisted interview preparation details for future AI question generation.
 * Role-enforced: candidates edit their own profile context; interviewers edit jobDescription.
 */
export async function updateRoomPreparation(roomId, user, updates) {
  assertValidObjectId(roomId);
  const room = await InterviewRoom.findById(roomId);
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }

  const membership = await requireRoomMembership(roomId, user._id);
  if (room.status === 'completed') {
    throw new AppError(
      409,
      'ROOM_COMPLETED',
      'Cannot modify preparation details after an interview has ended'
    );
  }

  const hasCandidateFields =
    updates.candidateExperienceLevel !== undefined ||
    updates.candidateSkills !== undefined ||
    updates.candidateSummary !== undefined;
  const hasInterviewerFields = updates.jobDescription !== undefined;

  if (hasCandidateFields && membership.role !== 'candidate') {
    throw new AppError(
      403,
      'CANDIDATE_ONLY',
      'Only the candidate can update experience level, skills, and summary'
    );
  }
  if (hasInterviewerFields && membership.role !== 'interviewer') {
    throw new AppError(
      403,
      'INTERVIEWER_ONLY',
      'Only the interviewer can update the job description'
    );
  }

  const nextPrep = {
    candidateExperienceLevel: room.preparation?.candidateExperienceLevel || '',
    candidateSkills: room.preparation?.candidateSkills || [],
    candidateSummary: room.preparation?.candidateSummary || '',
    jobDescription: room.preparation?.jobDescription || '',
    updatedAt: new Date(),
  };

  if (updates.candidateExperienceLevel !== undefined) {
    nextPrep.candidateExperienceLevel = updates.candidateExperienceLevel;
  }
  if (updates.candidateSkills !== undefined) {
    // Deduplicate skills case-insensitively while preserving display casing.
    const seen = new Set();
    nextPrep.candidateSkills = updates.candidateSkills.filter((skill) => {
      const key = skill.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  if (updates.candidateSummary !== undefined) {
    nextPrep.candidateSummary = updates.candidateSummary;
  }
  if (updates.jobDescription !== undefined) {
    nextPrep.jobDescription = updates.jobDescription;
  }

  room.preparation = nextPrep;
  await room.save();

  return {
    roomId: String(room._id),
    preparation: room.preparation,
  };
}

/**
 * Transitions an interview to `completed`. Strictly restricted to the room's interviewer.
 */
export async function endInterview(roomId, user) {
  assertValidObjectId(roomId);
  const room = await InterviewRoom.findById(roomId);
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }

  const membership = await requireRoomMembership(roomId, user._id);
  if (membership.role !== 'interviewer') {
    throw new AppError(
      403,
      'INTERVIEWER_ONLY',
      'Only the interviewer can end this interview'
    );
  }

  const updated =
    room.status === 'completed'
      ? room
      : await InterviewRoom.findOneAndUpdate(
          { _id: room._id, status: { $ne: 'completed' } },
          {
            $set: {
              status: 'completed',
              endedAt: new Date(),
              endedBy: user._id,
            },
          },
          { returnDocument: 'after' }
        );

  const memberships = await loadRoomMemberships(roomId);
  return serializeRoom(updated || room, 'interviewer', memberships);
}

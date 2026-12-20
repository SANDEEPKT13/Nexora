import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { InterviewRoom } from '../../models/interviewRoom.model.js';
import { ConsentRecord } from '../../models/consentRecord.model.js';
import { AppError } from '../../utils/AppError.js';
import { requireRoomMembership } from '../rooms/rooms.service.js';
import { abortRoomSessions } from './transcriptionControl.js';

function assertValidObjectId(id, label = 'room ID') {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(400, 'INVALID_ID', `Invalid ${label}`);
  }
}

export function serializeConsent(doc, config) {
  return {
    roomId: String(doc.roomId),
    overallState: doc.overallState,
    activeSessionId: doc.activeSessionId || null,
    policyVersion: doc.policyVersion || config.CONSENT_POLICY_VERSION,
    retentionDays: config.TRANSCRIPT_RETENTION_DAYS,
    interviewer: {
      status: doc.interviewer?.status || 'pending',
      updatedAt: doc.interviewer?.updatedAt || null,
    },
    candidate: {
      status: doc.candidate?.status || 'pending',
      updatedAt: doc.candidate?.updatedAt || null,
    },
    updatedAt: doc.updatedAt || null,
  };
}

async function getOrCreateConsentDoc(roomId, config) {
  let doc = await ConsentRecord.findOne({ roomId });
  if (!doc) {
    try {
      doc = await ConsentRecord.create({
        roomId,
        overallState: 'pending',
        activeSessionId: null,
        policyVersion: config.CONSENT_POLICY_VERSION,
        interviewer: { status: 'pending' },
        candidate: { status: 'pending' },
        events: [],
      });
    } catch (err) {
      if (err?.code === 11000) {
        doc = await ConsentRecord.findOne({ roomId });
      } else {
        throw err;
      }
    }
  }
  return doc;
}

export async function getRoomConsent(roomId, user, config) {
  assertValidObjectId(roomId);
  const room = await InterviewRoom.findById(roomId).lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }
  await requireRoomMembership(roomId, user._id);
  const doc = await getOrCreateConsentDoc(roomId, config);
  return serializeConsent(doc, config);
}

/**
 * Transitions the authoritative dual-consent state machine for a room.
 *
 * State rules:
 * - `active` requires BOTH interviewer AND candidate === 'granted'.
 * - `deny` sets overallState = 'denied' and clears activeSessionId.
 * - `revoke` IMMEDIATELY transitions overallState = 'revoked', clears
 *   activeSessionId, and aborts all in-flight STT HTTP requests.
 */
export async function recordConsentDecision({ roomId, user, decision, config }) {
  assertValidObjectId(roomId);
  const room = await InterviewRoom.findById(roomId).lean();
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }

  const membership = await requireRoomMembership(roomId, user._id);
  if (room.status === 'completed' && decision === 'grant') {
    throw new AppError(
      409,
      'ROOM_COMPLETED',
      'Cannot start AI transcription after an interview has ended'
    );
  }

  const doc = await getOrCreateConsentDoc(roomId, config);
  const roleKey = membership.role; // 'interviewer' | 'candidate'
  const otherKey = roleKey === 'interviewer' ? 'candidate' : 'interviewer';
  const now = new Date();
  const previousSessionId = doc.activeSessionId;

  const actionMap = {
    grant: 'granted',
    deny: 'denied',
    revoke: 'revoked',
  };
  const nextParticipantStatus = actionMap[decision];

  doc[roleKey] = {
    userId: user._id,
    status: nextParticipantStatus,
    updatedAt: now,
  };
  doc.policyVersion = config.CONSENT_POLICY_VERSION;
  doc.events.push({
    actorId: user._id,
    actorRole: roleKey,
    action: nextParticipantStatus,
    sessionId: previousSessionId,
    policyVersion: config.CONSENT_POLICY_VERSION,
    timestamp: now,
  });

  if (decision === 'revoke') {
    doc.overallState = 'revoked';
    doc.activeSessionId = null;
    if (previousSessionId) {
      doc.events.push({
        actorId: user._id,
        actorRole: roleKey,
        action: 'session_stopped',
        sessionId: previousSessionId,
        policyVersion: config.CONSENT_POLICY_VERSION,
        timestamp: now,
      });
    }
    await doc.save();
    abortRoomSessions(roomId);
  } else if (decision === 'deny') {
    doc.overallState = 'denied';
    doc.activeSessionId = null;
    if (previousSessionId) {
      doc.events.push({
        actorId: user._id,
        actorRole: roleKey,
        action: 'session_stopped',
        sessionId: previousSessionId,
        policyVersion: config.CONSENT_POLICY_VERSION,
        timestamp: now,
      });
    }
    await doc.save();
    abortRoomSessions(roomId);
  } else {
    // decision === 'grant'
    const otherStatus = doc[otherKey]?.status || 'pending';
    if (otherStatus === 'granted') {
      if (doc.overallState !== 'active' || !doc.activeSessionId) {
        const newSessionId = `tsess-${crypto.randomUUID()}`;
        doc.overallState = 'active';
        doc.activeSessionId = newSessionId;
        doc.events.push({
          actorId: user._id,
          actorRole: roleKey,
          action: 'session_started',
          sessionId: newSessionId,
          policyVersion: config.CONSENT_POLICY_VERSION,
          timestamp: now,
        });
      }
    } else if (doc.overallState !== 'denied' && doc.overallState !== 'revoked') {
      doc.overallState = 'pending';
    } else if (otherStatus === 'pending') {
      doc.overallState = 'pending';
    }
    await doc.save();
  }

  // Unified candidate consent (approved UX update): granting transcript consent
  // also grants AI resume-analysis permission; denying/revoking revokes it.
  let syncedPermission = null;
  if (roleKey === 'candidate') {
    const nextPermStatus = decision === 'grant' ? 'granted' : 'revoked';
    const updatedRoom = await InterviewRoom.findByIdAndUpdate(
      roomId,
      {
        $set: {
          aiQuestionPermission: {
            status: nextPermStatus,
            updatedAt: now,
            updatedBy: user._id,
          },
        },
      },
      { returnDocument: 'after' }
    )
      .select('aiQuestionPermission')
      .lean();
    if (updatedRoom?.aiQuestionPermission) {
      syncedPermission = {
        status: updatedRoom.aiQuestionPermission.status,
        updatedAt: updatedRoom.aiQuestionPermission.updatedAt,
      };
    }
  }

  const serialized = serializeConsent(doc, config);
  if (syncedPermission) {
    serialized.syncedAiQuestionPermission = syncedPermission;
  }
  return serialized;
}

/**
 * Verifies live dual consent and active session match in MongoDB.
 */
export async function verifyActiveConsentSession(roomId, expectedSessionId = null) {
  const doc = await ConsentRecord.findOne({ roomId }).lean();
  if (!doc || doc.overallState !== 'active' || !doc.activeSessionId) {
    return { active: false, consent: doc };
  }
  if (expectedSessionId && doc.activeSessionId !== expectedSessionId) {
    return { active: false, consent: doc };
  }
  return { active: true, sessionId: doc.activeSessionId, consent: doc };
}

/**
 * Cleanly stops active transcription when the interview ends.
 */
export async function stopConsentSessionOnRoomEnd(roomId, actorId, config) {
  abortRoomSessions(roomId);
  const doc = await ConsentRecord.findOne({ roomId });
  if (!doc || !doc.activeSessionId) return null;

  const prev = doc.activeSessionId;
  doc.activeSessionId = null;
  doc.overallState = 'revoked';
  doc.events.push({
    actorId,
    actorRole: 'interviewer',
    action: 'session_stopped',
    sessionId: prev,
    policyVersion: config.CONSENT_POLICY_VERSION,
    timestamp: new Date(),
  });
  await doc.save();
  return serializeConsent(doc, config);
}

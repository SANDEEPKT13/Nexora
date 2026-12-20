import mongoose from 'mongoose';
import { InterviewRoom } from '../../models/interviewRoom.model.js';
import { FileRecord } from '../../models/file.model.js';
import { TranscriptSegment } from '../../models/transcriptSegment.model.js';
import { QuestionSet } from '../../models/questionSet.model.js';
import { AnswerEvaluation } from '../../models/answerEvaluation.model.js';
import { InterviewReport } from '../../models/interviewReport.model.js';
import { AIJob } from '../../models/aiJob.model.js';
import { ConsentRecord } from '../../models/consentRecord.model.js';
import { AppError } from '../../utils/AppError.js';
import { requireRoomMembership } from '../rooms/rooms.service.js';
import { abortRoomSessions } from '../transcription/transcriptionControl.js';
import { logger } from '../../utils/logger.js';

/**
 * Cascading privacy deletion for all sensitive interview artifacts in a room.
 *
 * Security & privacy invariants:
 * - Strictly restricted to the room's verified `interviewer`.
 * - Immediately aborts any in-flight STT or evaluation HTTP requests.
 * - Deletes physical files from local/S3 storage before/alongside DB records.
 * - Purges `FileRecord`, `TranscriptSegment`, `QuestionSet`, `AnswerEvaluation`,
 *   `InterviewReport`, queued/stored `AIJob` rows, and clears room resume/prep fields.
 * - Never logs sensitive content; logs deleted counts metadata only.
 */
export async function purgeRoomData({ roomId, user, storage }) {
  if (!mongoose.Types.ObjectId.isValid(roomId)) {
    throw new AppError(400, 'INVALID_ID', 'Invalid room ID');
  }

  const room = await InterviewRoom.findById(roomId);
  if (!room) {
    throw new AppError(404, 'ROOM_NOT_FOUND', 'Interview room not found');
  }

  const membership = await requireRoomMembership(roomId, user._id);
  if (membership.role !== 'interviewer') {
    throw new AppError(
      403,
      'INTERVIEWER_ONLY',
      'Only the room interviewer can trigger full interview data deletion.'
    );
  }

  // Stop active STT / evaluation calls immediately so late results cannot repopulate DB.
  abortRoomSessions(roomId);

  const files = await FileRecord.find({ roomId }).select('+storageKey').lean();
  let deletedStorageObjects = 0;
  for (const f of files) {
    if (f.storageKey && storage) {
      await storage.deleteFile(f.storageKey).catch(() => {});
      deletedStorageObjects += 1;
    }
  }

  const [
    filesRes,
    transcriptsRes,
    questionsRes,
    evalsRes,
    reportsRes,
    jobsRes,
  ] = await Promise.all([
    FileRecord.deleteMany({ roomId }),
    TranscriptSegment.deleteMany({ roomId }),
    QuestionSet.deleteMany({ roomId }),
    AnswerEvaluation.deleteMany({ roomId }),
    InterviewReport.deleteMany({ roomId }),
    AIJob.deleteMany({ roomId }),
  ]);

  // Clear stored preparation fields & active resume pointer on the room itself.
  room.activeResumeFileId = null;
  room.prepVersion = (room.prepVersion || 1) + 1;
  room.preparation = {
    candidateExperienceLevel: '',
    candidateSkills: [],
    candidateSummary: '',
    jobDescription: '',
    updatedAt: new Date(),
  };
  room.aiQuestionPermission = {
    status: 'revoked',
    updatedAt: new Date(),
    updatedBy: user._id,
  };
  await room.save();

  await ConsentRecord.updateOne(
    { roomId },
    {
      $set: {
        overallState: 'revoked',
        activeSessionId: null,
      },
    }
  );

  const counts = {
    storageObjects: deletedStorageObjects,
    files: filesRes.deletedCount || 0,
    transcriptSegments: transcriptsRes.deletedCount || 0,
    questionSets: questionsRes.deletedCount || 0,
    evaluations: evalsRes.deletedCount || 0,
    reports: reportsRes.deletedCount || 0,
    jobs: jobsRes.deletedCount || 0,
  };

  logger.info('room_data_purged', {
    event: 'privacy_deletion',
    roomId: String(roomId),
    actorId: String(user._id),
    counts,
  });

  return { roomId: String(roomId), deleted: counts };
}

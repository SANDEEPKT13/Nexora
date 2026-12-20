import { interviewerChannelName } from '../../sockets/channels.js';
import {
  evaluateCandidateAnswer,
  listRoomEvaluations,
  updateEvaluationOverride,
  updateFollowUpStatus,
} from './evaluations.service.js';

export function createEvaluationsController(config, aiClient) {
  return {
    async evaluate(req, res, next) {
      try {
        const io = req.app.locals.io;
        const roomChannel = interviewerChannelName(req.params.roomId);

        if (io) {
          io.to(roomChannel).emit('ai:evaluation-status', {
            roomId: req.params.roomId,
            questionId: req.body.questionId,
            status: 'processing',
          });
        }

        const result = await evaluateCandidateAnswer({
          roomId: req.params.roomId,
          user: req.user,
          payload: req.body,
          config,
          aiClient,
        });

        if (io && !result.discarded && result.evaluation) {
          io.to(roomChannel).emit('ai:evaluation-ready', {
            roomId: req.params.roomId,
            evaluation: result.evaluation,
            cached: result.cached,
          });
        } else if (io && result.discarded) {
          io.to(roomChannel).emit('ai:evaluation-status', {
            roomId: req.params.roomId,
            questionId: req.body.questionId,
            status: 'discarded',
          });
        }

        return res.status(result.discarded ? 202 : 200).json(result);
      } catch (err) {
        const io = req.app.locals.io;
        if (io) {
          io.to(interviewerChannelName(req.params.roomId)).emit('ai:evaluation-status', {
            roomId: req.params.roomId,
            questionId: req.body?.questionId || null,
            status: 'failed',
            errorCode: err?.code || 'EVALUATION_ERROR',
          });
        }
        return next(err);
      }
    },

    async list(req, res, next) {
      try {
        const limit = req.query.limit ? Number(req.query.limit) : 50;
        const skip = req.query.skip ? Number(req.query.skip) : 0;
        const evaluations = await listRoomEvaluations(req.params.roomId, req.user, {
          limit,
          skip,
        });
        return res.status(200).json({
          evaluations,
          pagination: { limit: Math.max(1, Math.min(100, limit || 50)), skip: Math.max(0, skip || 0), returned: evaluations.length },
        });
      } catch (err) {
        return next(err);
      }
    },

    async override(req, res, next) {
      try {
        const evaluation = await updateEvaluationOverride(
          req.params.roomId,
          req.params.evaluationId,
          req.user,
          req.body
        );
        const io = req.app.locals.io;
        if (io) {
          io.to(interviewerChannelName(req.params.roomId)).emit('ai:evaluation-ready', {
            roomId: req.params.roomId,
            evaluation,
            cached: false,
          });
        }
        return res.status(200).json({ evaluation });
      } catch (err) {
        return next(err);
      }
    },

    async updateFollowUp(req, res, next) {
      try {
        const evaluation = await updateFollowUpStatus(
          req.params.roomId,
          req.params.evaluationId,
          req.params.followUpId,
          req.user,
          req.body.status
        );
        const io = req.app.locals.io;
        if (io) {
          io.to(interviewerChannelName(req.params.roomId)).emit('ai:evaluation-ready', {
            roomId: req.params.roomId,
            evaluation,
            cached: false,
          });
        }
        return res.status(200).json({ evaluation });
      } catch (err) {
        return next(err);
      }
    },
  };
}

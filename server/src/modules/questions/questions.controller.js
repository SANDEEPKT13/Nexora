import { roomChannelName } from '../../sockets/channels.js';
import {
  deleteQuestionItem,
  generateQuestionSet,
  getLatestQuestionSet,
  reorderQuestionItems,
  updateAiQuestionPermission,
  updateQuestionItem,
} from './questions.service.js';

export function createQuestionsController(aiClient) {
  return {
    async setPermission(req, res, next) {
      try {
        const result = await updateAiQuestionPermission(
          req.params.roomId,
          req.user,
          req.body.decision
        );

        // Both participants see AI analysis permission status.
        const io = req.app.locals.io;
        if (io) {
          io.to(roomChannelName(result.roomId)).emit('ai:permission-updated', result);
        }

        return res.status(200).json(result);
      } catch (err) {
        return next(err);
      }
    },

    async getLatest(req, res, next) {
      try {
        const result = await getLatestQuestionSet(req.params.roomId, req.user);
        return res.status(200).json(result);
      } catch (err) {
        return next(err);
      }
    },

    async generate(req, res, next) {
      try {
        const questionSet = await generateQuestionSet({
          roomId: req.params.roomId,
          user: req.user,
          requestedCount: req.body.requestedCount,
          difficulty: req.body.difficulty,
          aiClient,
          io: req.app.locals.io,
        });
        return res.status(200).json({ questionSet });
      } catch (err) {
        return next(err);
      }
    },

    async updateQuestion(req, res, next) {
      try {
        const questionSet = await updateQuestionItem(
          req.params.roomId,
          req.user,
          req.params.questionId,
          req.body
        );
        return res.status(200).json({ questionSet });
      } catch (err) {
        return next(err);
      }
    },

    async deleteQuestion(req, res, next) {
      try {
        const questionSet = await deleteQuestionItem(
          req.params.roomId,
          req.user,
          req.params.questionId
        );
        return res.status(200).json({ questionSet });
      } catch (err) {
        return next(err);
      }
    },

    async reorder(req, res, next) {
      try {
        const questionSet = await reorderQuestionItems(
          req.params.roomId,
          req.user,
          req.body.orderedIds
        );
        return res.status(200).json({ questionSet });
      } catch (err) {
        return next(err);
      }
    },
  };
}

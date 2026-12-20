import {
  enqueueAiJob,
  getAuthorizedJobStatus,
  listRoomJobs,
} from './jobs.service.js';

export function createJobsController(config, jobQueue, storage, aiClient) {
  return {
    async enqueue(req, res, next) {
      try {
        const result = await enqueueAiJob({
          payload: req.body,
          user: req.user,
          config,
          jobQueue,
          storage,
          aiClient,
        });
        const statusCode = result.queued ? 202 : 200;
        return res.status(statusCode).json(result);
      } catch (err) {
        return next(err);
      }
    },

    async getStatus(req, res, next) {
      try {
        const job = await getAuthorizedJobStatus(req.params.jobId, req.user);
        return res.status(200).json({ job });
      } catch (err) {
        return next(err);
      }
    },

    async listForRoom(req, res, next) {
      try {
        const jobs = await listRoomJobs(req.params.roomId, req.user);
        return res.status(200).json({ jobs });
      } catch (err) {
        return next(err);
      }
    },
  };
}

import { interviewerChannelName, roomChannelName } from '../../sockets/channels.js';
import {
  approveInterviewReport,
  editInterviewerReport,
  generateInterviewReport,
  getReportForExport,
  getReportsForMember,
  getTranscriptForExport,
  publishInterviewReport,
} from './reports.service.js';
import { buildReportPdfBuffer, buildTranscriptExport } from './reportExport.js';

export function createReportsController(aiClient) {
  return {
    async generate(req, res, next) {
      try {
        const report = await generateInterviewReport({
          roomId: req.params.roomId,
          user: req.user,
          aiClient,
        });
        const io = req.app.locals.io;
        if (io) {
          io.to(interviewerChannelName(req.params.roomId)).emit('ai:report-ready', {
            roomId: req.params.roomId,
            report,
          });
        }
        return res.status(200).json({ report });
      } catch (err) {
        return next(err);
      }
    },

    async list(req, res, next) {
      try {
        const data = await getReportsForMember(req.params.roomId, req.user);
        return res.status(200).json(data);
      } catch (err) {
        return next(err);
      }
    },

    async edit(req, res, next) {
      try {
        const report = await editInterviewerReport(
          req.params.roomId,
          req.params.reportId,
          req.user,
          req.body
        );
        return res.status(200).json({ report });
      } catch (err) {
        return next(err);
      }
    },

    async approve(req, res, next) {
      try {
        const report = await approveInterviewReport(
          req.params.roomId,
          req.params.reportId,
          req.user
        );
        return res.status(200).json({ report });
      } catch (err) {
        return next(err);
      }
    },

    async publish(req, res, next) {
      try {
        const { report, candidateView } = await publishInterviewReport(
          req.params.roomId,
          req.params.reportId,
          req.user
        );
        const io = req.app.locals.io;
        if (io) {
          // Notify the shared room strictly with publication metadata — never private notes.
          io.to(roomChannelName(req.params.roomId)).emit('report:published', {
            roomId: req.params.roomId,
            reportId: candidateView.id,
            version: candidateView.version,
            publishedAt: candidateView.publishedAt,
          });
        }
        return res.status(200).json({ report });
      } catch (err) {
        return next(err);
      }
    },

    async exportPdf(req, res, next) {
      try {
        const { isCandidateView, report } = await getReportForExport(
          req.params.roomId,
          req.params.reportId,
          req.user
        );
        const buffer = await buildReportPdfBuffer({ report, isCandidateView });
        const suffix = isCandidateView ? 'feedback' : 'report';
        const safeName = `nexora-${suffix}-v${report.version || 1}.pdf`;

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).send(buffer);
      } catch (err) {
        return next(err);
      }
    },

    async exportTranscript(req, res, next) {
      try {
        const format = String(req.query.format || 'txt').toLowerCase() === 'json' ? 'json' : 'txt';
        const { room, segments } = await getTranscriptForExport(req.params.roomId, req.user);
        const exported = buildTranscriptExport({ room, segments, format });

        res.setHeader('Content-Type', exported.contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).send(exported.body);
      } catch (err) {
        return next(err);
      }
    },
  };
}

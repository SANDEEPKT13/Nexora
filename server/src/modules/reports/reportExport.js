import PDFDocument from 'pdfkit';

function safeText(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
}

function formatDuration(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}m ${rem}s`;
}

function formatMs(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Generates a clean multi-page PDF buffer using PDFKit (pure JS, no HTML execution).
 * Strictly switches content source between full interviewer view and filtered candidateView.
 */
export async function buildReportPdfBuffer({ report, isCandidateView }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 48,
      info: {
        Title: safeText(
          isCandidateView
            ? `NEXORA Feedback Report - ${report.interviewTitle || 'Interview'}`
            : `NEXORA Interview Report - ${report.interviewTitle || 'Interview'}`
        ),
        Author: 'NEXORA 2.0',
      },
    });

    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const addSectionTitle = (title) => {
      if (doc.y > 700) doc.addPage();
      doc.moveDown(0.9);
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text(safeText(title));
      doc.moveTo(48, doc.y + 2).lineTo(547, doc.y + 2).strokeColor('#cbd5e1').lineWidth(0.6).stroke();
      doc.moveDown(0.4);
      doc.font('Helvetica').fontSize(9.5).fillColor('#1e293b');
    };

    const addBullets = (items, emptyLabel = 'None recorded.') => {
      const list = Array.isArray(items) ? items.filter(Boolean) : [];
      if (!list.length) {
        doc.fillColor('#64748b').text(emptyLabel).fillColor('#1e293b');
        return;
      }
      for (const item of list) {
        if (doc.y > 740) doc.addPage();
        doc.text(`• ${safeText(item)}`, { indent: 8 });
      }
    };

    // Header banner
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#0284c7').text('NEXORA 2.0');
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#0f172a').text(
      safeText(isCandidateView ? 'Candidate Feedback Report' : 'Interviewer Performance Report')
    );
    doc.font('Helvetica').fontSize(9).fillColor('#475569').text(
      `${safeText(report.interviewTitle || 'Interview')}  |  Role: ${safeText(report.jobRole || 'N/A')}  |  Duration: ${formatDuration(report.durationSeconds)}  |  Version: v${report.version || 1}`
    );
    doc.moveDown(0.4);
    doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#64748b').text(
      'Advisory Notice: AI-assisted interview assessments require human review and do not represent automated hiring or rejection decisions.'
    );

    // Executive Summary
    addSectionTitle('Summary');
    doc.text(safeText(report.overallSummary || 'No summary available.'));

    // Deterministic Scores
    addSectionTitle('Overall Scores & Coverage');
    const scoreStr = (val) => (val === null || val === undefined ? 'N/A (Insufficient evidence)' : `${val} / 10`);
    doc.text(`Technical Correctness: ${scoreStr(report.technicalScore)}`);
    doc.text(`Answer Completeness:   ${scoreStr(report.completenessScore)}`);
    doc.text(`Problem-Solving:       ${scoreStr(report.problemSolvingScore)}`);
    if (report.questionCoverage) {
      const cov = report.questionCoverage;
      doc.moveDown(0.25);
      doc.text(
        `Question Coverage: ${cov.askedCount || 0} asked / ${cov.totalQuestions || 0} total  |  ${cov.skippedCount || 0} skipped  |  ${cov.validScoredCount || 0} scored`
      );
    }
    if (report.scoringMethodology) {
      doc.moveDown(0.25);
      doc.fontSize(8.2).fillColor('#475569').text(safeText(report.scoringMethodology));
      doc.fontSize(9.5).fillColor('#1e293b');
    }

    // Skill-wise Breakdown
    if (Array.isArray(report.skillBreakdown) && report.skillBreakdown.length > 0) {
      addSectionTitle('Skill-Wise Performance Breakdown');
      for (const skill of report.skillBreakdown) {
        if (doc.y > 730) doc.addPage();
        const avg = skill.averageTechnicalScore ?? 'N/A';
        doc.font('Helvetica-Bold').text(
          `${safeText(skill.category).toUpperCase()} — Avg Technical: ${avg === 'N/A' ? 'N/A' : `${avg}/10`} (${skill.scoredCount}/${skill.questionCount} scored)`
        );
        doc.font('Helvetica');
        if (skill.averageTechnicalScore !== null && skill.averageTechnicalScore !== undefined) {
          const barY = doc.y + 2;
          doc.rect(48, barY, 200, 7).fillColor('#e2e8f0').fill();
          doc.rect(48, barY, Math.max(0, Math.min(200, (skill.averageTechnicalScore / 10) * 200)), 7)
            .fillColor('#0284c7').fill();
          doc.fillColor('#1e293b');
          doc.y = barY + 13;
        }
      }
    }

    // Strengths & Areas for Improvement
    addSectionTitle('Demonstrated Strengths');
    addBullets(report.strengths);

    addSectionTitle('Areas for Improvement');
    addBullets(report.areasForImprovement);

    // Personalized Learning Recommendations
    addSectionTitle('Personalized Learning Recommendations');
    const recs = Array.isArray(report.learningRecommendations) ? report.learningRecommendations : [];
    if (!recs.length) {
      doc.fillColor('#64748b').text('No recommendations recorded.').fillColor('#1e293b');
    } else {
      for (const rec of recs) {
        if (doc.y > 720) doc.addPage();
        doc.font('Helvetica-Bold').text(`${safeText(rec.topic)} [${safeText(rec.priority || 'medium').toUpperCase()}]`);
        doc.font('Helvetica').text(`Rationale: ${safeText(rec.rationale)}`);
        doc.text(`Suggested action: ${safeText(rec.suggestedAction || rec.suggested_action)}`);
        doc.moveDown(0.3);
      }
    }

    // Interviewer-ONLY sections (strictly omitted in candidate PDFs!)
    if (!isCandidateView) {
      if (Array.isArray(report.questionBreakdown) && report.questionBreakdown.length > 0) {
        addSectionTitle('Question-by-Question Analysis (Interviewer Only)');
        for (const q of report.questionBreakdown) {
          if (doc.y > 710) doc.addPage();
          doc.font('Helvetica-Bold').text(
            `[${safeText(q.category)} / ${safeText(q.difficulty)} / ${safeText(q.questionStatus)}] ${safeText(q.questionText)}`
          );
          doc.font('Helvetica').text(
            `Score: Tech ${q.technicalScore ?? 'N/A'} | Complete ${q.completenessScore ?? 'N/A'} | Status: ${safeText(q.assessmentStatus || 'unscored')}${q.overrideApplied ? ' (Interviewer override applied)' : ''}`
          );
          if (q.answerSummary) doc.text(`Summary: ${safeText(q.answerSummary)}`);
          if (q.interviewerNotes) doc.text(`Notes: ${safeText(q.interviewerNotes)}`);
          doc.moveDown(0.3);
        }
      }

      if (Array.isArray(report.supportingReferences) && report.supportingReferences.length > 0) {
        addSectionTitle('Supporting Transcript Excerpts (Interviewer Only)');
        for (const ref of report.supportingReferences) {
          if (doc.y > 740) doc.addPage();
          doc.text(`[${formatMs(ref.startMs)}] "${safeText(ref.quote)}"`, { indent: 8 });
        }
      }

      if (report.interviewerNotes) {
        addSectionTitle('Private Interviewer Notes');
        doc.text(safeText(report.interviewerNotes));
      }
    }

    // Limitations
    if (Array.isArray(report.limitations) && report.limitations.length > 0) {
      addSectionTitle('Limitations & Uncertainty');
      addBullets(report.limitations);
    }

    doc.end();
  });
}

/**
 * Formats authorized transcript export in TXT or JSON (never contains private notes/rubrics).
 */
export function buildTranscriptExport({ room, segments, format }) {
  const safeTitle = safeText(room.title || 'interview').replace(/[^a-zA-Z0-9-_]+/g, '-').toLowerCase();

  if (format === 'json') {
    const payload = {
      interviewId: String(room._id),
      title: room.title,
      jobRole: room.jobRole,
      exportedAt: new Date().toISOString(),
      segments: segments.map((s) => ({
        id: String(s._id),
        speakerRole: s.speakerRole,
        speakerName: s.speakerName,
        startMs: s.startMs,
        endMs: s.endMs,
        timestamp: formatMs(s.startMs),
        text: s.text,
      })),
    };
    return {
      filename: `${safeTitle}-transcript.json`,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(payload, null, 2),
    };
  }

  const lines = [
    `NEXORA 2.0 — Transcript Export`,
    `Interview: ${room.title}`,
    `Role: ${room.jobRole}`,
    `Exported: ${new Date().toISOString()}`,
    `--------------------------------------------------`,
    '',
  ];
  for (const s of segments) {
    lines.push(`[${formatMs(s.startMs)}] ${s.speakerRole.toUpperCase()} (${s.speakerName}): ${s.text}`);
  }
  return {
    filename: `${safeTitle}-transcript.txt`,
    contentType: 'text/plain; charset=utf-8',
    body: lines.join('\n'),
  };
}

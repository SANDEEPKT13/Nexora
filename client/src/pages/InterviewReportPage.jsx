import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  approveReportRequest,
  downloadReportPdf,
  downloadTranscriptExport,
  editReportRequest,
  generateReportRequest,
  getReportsRequest,
  publishReportRequest,
} from '../api/reports.js';

const REPORT_STATUS_STYLE = {
  generating: { label: 'Generating', cls: 'border-sky-500/40 bg-sky-500/15 text-sky-200' },
  draft: { label: 'Draft', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200' },
  approved: { label: 'Approved', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200' },
  published: { label: 'Published', cls: 'border-emerald-400/50 bg-emerald-500/20 text-emerald-100' },
  failed: { label: 'Failed', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200' },
};

function formatDuration(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

function formatMs(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function InterviewReportPage() {
  const { roomId } = useParams();

  const [role, setRole] = useState(null);
  const [roomStatus, setRoomStatus] = useState('');
  const [reports, setReports] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionBusy, setActionBusy] = useState('');
  const [editing, setEditing] = useState(false);

  const [editSummary, setEditSummary] = useState('');
  const [editStrengths, setEditStrengths] = useState('');
  const [editImprovements, setEditImprovements] = useState('');
  const [editNotes, setEditNotes] = useState('');

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await getReportsRequest(roomId);
      setRole(data.role);
      setRoomStatus(data.roomStatus || '');
      const list = data.reports || [];
      setReports(list);
      setSelectedId((prev) => (prev && list.some((r) => r.id === prev) ? prev : list[0]?.id || null));
    } catch (err) {
      setError(err.normalized?.message || 'Unable to load interview report.');
    } finally {
      setLoading(false);
    }
  }, [roomId]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const activeReport = useMemo(
    () => reports.find((r) => r.id === selectedId) || reports[0] || null,
    [reports, selectedId]
  );

  useEffect(() => {
    if (!activeReport) return;
    setEditSummary(activeReport.overallSummary || '');
    setEditStrengths((activeReport.strengths || []).join('\n'));
    setEditImprovements((activeReport.areasForImprovement || []).join('\n'));
    setEditNotes(activeReport.interviewerNotes || '');
  }, [activeReport?.id, activeReport?.updatedAt]);

  const isInterviewer = role === 'interviewer';
  const statusStyle = activeReport?.status
    ? REPORT_STATUS_STYLE[activeReport.status] || REPORT_STATUS_STYLE.draft
    : null;

  const handleGenerate = async () => {
    setActionBusy('generate');
    setError('');
    try {
      const data = await generateReportRequest(roomId);
      if (data.report) {
        setReports((prev) => [data.report, ...prev]);
        setSelectedId(data.report.id);
      }
    } catch (err) {
      setError(err.normalized?.message || 'Report generation failed.');
    } finally {
      setActionBusy('');
    }
  };

  const handleSaveEdits = async (event) => {
    event.preventDefault();
    if (!activeReport) return;
    setActionBusy('edit');
    setError('');
    try {
      const payload = {
        executiveSummary: editSummary.trim(),
        strengths: editStrengths
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        areasForImprovement: editImprovements
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        interviewerNotes: editNotes.trim(),
      };
      const data = await editReportRequest(roomId, activeReport.id, payload);
      if (data.report) {
        setReports((prev) => prev.map((r) => (r.id === data.report.id ? data.report : r)));
        setEditing(false);
      }
    } catch (err) {
      setError(err.normalized?.message || 'Failed to save edits.');
    } finally {
      setActionBusy('');
    }
  };

  const handleApprove = async () => {
    if (!activeReport) return;
    setActionBusy('approve');
    setError('');
    try {
      const data = await approveReportRequest(roomId, activeReport.id);
      setReports((prev) => prev.map((r) => (r.id === data.report.id ? data.report : r)));
    } catch (err) {
      setError(err.normalized?.message || 'Failed to approve report.');
    } finally {
      setActionBusy('');
    }
  };

  const handlePublish = async () => {
    if (!activeReport) return;
    setActionBusy('publish');
    setError('');
    try {
      const data = await publishReportRequest(roomId, activeReport.id);
      setReports((prev) => prev.map((r) => (r.id === data.report.id ? data.report : r)));
    } catch (err) {
      setError(err.normalized?.message || 'Failed to publish report.');
    } finally {
      setActionBusy('');
    }
  };

  const handleExportPdf = async () => {
    if (!activeReport) return;
    setActionBusy('pdf');
    setError('');
    try {
      await downloadReportPdf(roomId, activeReport.id, activeReport.version || 1);
    } catch (err) {
      setError(err.normalized?.message || 'Failed to download PDF.');
    } finally {
      setActionBusy('');
    }
  };

  const handleExportTranscript = async (format) => {
    setActionBusy(`tx-${format}`);
    setError('');
    try {
      await downloadTranscriptExport(roomId, format);
    } catch (err) {
      setError(err.normalized?.message || `Failed to export ${format.toUpperCase()} transcript.`);
    } finally {
      setActionBusy('');
    }
  };

  return (
    <div className="min-h-screen px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
          <div>
            <div className="flex items-center gap-3 text-xs text-slate-400">
              <Link to="/dashboard" className="hover:text-sky-300">
                ← Dashboard
              </Link>
              <span>·</span>
              <Link to={`/rooms/${roomId}`} className="hover:text-sky-300">
                Interview room
              </Link>
            </div>
            <h1 className="mt-2 text-2xl font-semibold text-white">
              {isInterviewer ? 'Interview Performance Report' : 'Interview Feedback Report'}
            </h1>
            <p className="mt-1 text-xs text-slate-400">
              Advisory notice: AI-assisted assessments require human review and do not represent
              automated hiring or rejection decisions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isInterviewer ? (
              <button
                type="button"
                onClick={handleGenerate}
                disabled={actionBusy === 'generate' || roomStatus !== 'completed'}
                className="cursor-pointer rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {actionBusy === 'generate'
                  ? 'Generating...'
                  : reports.length > 0
                    ? 'Regenerate report'
                    : 'Generate report'}
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => handleExportTranscript('txt')}
              disabled={Boolean(actionBusy)}
              className="cursor-pointer rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-400/50 disabled:opacity-50"
            >
              Export TXT
            </button>
            <button
              type="button"
              onClick={() => handleExportTranscript('json')}
              disabled={Boolean(actionBusy)}
              className="cursor-pointer rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-400/50 disabled:opacity-50"
            >
              Export JSON
            </button>
          </div>
        </header>

        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
          >
            {error}
          </div>
        ) : null}

        {loading ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-8 text-sm text-slate-400">
            Loading report...
          </div>
        ) : !activeReport ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/50 p-10 text-center">
            <h2 className="text-base font-semibold text-white">
              {isInterviewer ? 'No report generated yet' : 'No feedback report published yet'}
            </h2>
            <p className="mt-2 text-sm text-slate-400">
              {isInterviewer
                ? roomStatus === 'completed'
                  ? 'Click "Generate report" above to synthesize the transcript, rubric evaluations, and deterministic scores.'
                  : 'End the interview first before generating the post-interview report.'
                : 'The interviewer has not yet reviewed and published your feedback report.'}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2.5">
                {statusStyle ? (
                  <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusStyle.cls}`}>
                    {statusStyle.label}
                  </span>
                ) : null}
                <span className="text-xs text-slate-300">
                  {activeReport.interviewTitle} · {activeReport.jobRole} ·{' '}
                  {formatDuration(activeReport.durationSeconds)}
                </span>
                {isInterviewer && reports.length > 1 ? (
                  <select
                    value={activeReport.id}
                    onChange={(e) => setSelectedId(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
                  >
                    {reports.map((r) => (
                      <option key={r.id} value={r.id}>
                        v{r.version} ({r.status})
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-xs text-slate-500">v{activeReport.version || 1}</span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isInterviewer && ['draft', 'approved', 'published'].includes(activeReport.status) ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setEditing((v) => !v)}
                      className="cursor-pointer rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-400/50"
                    >
                      {editing ? 'Cancel edit' : 'Edit & notes'}
                    </button>
                    {activeReport.status === 'draft' ? (
                      <button
                        type="button"
                        onClick={handleApprove}
                        disabled={actionBusy === 'approve'}
                        className="cursor-pointer rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                      >
                        {actionBusy === 'approve' ? 'Approving...' : 'Approve report'}
                      </button>
                    ) : null}
                    {activeReport.status === 'approved' ? (
                      <button
                        type="button"
                        onClick={handlePublish}
                        disabled={actionBusy === 'publish'}
                        className="cursor-pointer rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                      >
                        {actionBusy === 'publish' ? 'Publishing...' : 'Publish to candidate'}
                      </button>
                    ) : null}
                  </>
                ) : null}

                {activeReport.status !== 'failed' ? (
                  <button
                    type="button"
                    onClick={handleExportPdf}
                    disabled={actionBusy === 'pdf'}
                    className="cursor-pointer rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
                  >
                    {actionBusy === 'pdf' ? 'Preparing PDF...' : 'Download PDF'}
                  </button>
                ) : null}
              </div>
            </div>

            {activeReport.status === 'failed' ? (
              <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-5 text-sm text-rose-200">
                {activeReport.errorMessage || 'Report generation failed.'}
              </div>
            ) : (
              <>
                {/* Deterministic Score Cards */}
                <div className="grid gap-4 sm:grid-cols-4">
                  <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
                    <p className="text-[11px] uppercase tracking-wide text-slate-400">Technical</p>
                    <p className="mt-1 text-2xl font-semibold text-white">
                      {activeReport.technicalScore !== null && activeReport.technicalScore !== undefined
                        ? `${activeReport.technicalScore}/10`
                        : 'N/A'}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
                    <p className="text-[11px] uppercase tracking-wide text-slate-400">Completeness</p>
                    <p className="mt-1 text-2xl font-semibold text-white">
                      {activeReport.completenessScore !== null && activeReport.completenessScore !== undefined
                        ? `${activeReport.completenessScore}/10`
                        : 'N/A'}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
                    <p className="text-[11px] uppercase tracking-wide text-slate-400">Problem-Solving</p>
                    <p className="mt-1 text-2xl font-semibold text-white">
                      {activeReport.problemSolvingScore !== null && activeReport.problemSolvingScore !== undefined
                        ? `${activeReport.problemSolvingScore}/10`
                        : 'N/A'}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
                    <p className="text-[11px] uppercase tracking-wide text-slate-400">Coverage</p>
                    <p className="mt-1 text-2xl font-semibold text-white">
                      {activeReport.questionCoverage?.askedCount || 0}/
                      {activeReport.questionCoverage?.totalQuestions || 0}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {activeReport.questionCoverage?.skippedCount || 0} skipped ·{' '}
                      {activeReport.questionCoverage?.validScoredCount || 0} scored
                    </p>
                  </div>
                </div>

                {/* Interviewer Edit Form */}
                {isInterviewer && editing ? (
                  <form
                    onSubmit={handleSaveEdits}
                    className="space-y-4 rounded-2xl border border-sky-500/35 bg-slate-900/90 p-5"
                  >
                    <p className="text-xs text-slate-300">
                      Edits save separately from the immutable AI report. Approving resets whenever
                      an approved report is edited.
                    </p>
                    <div>
                      <label className="text-xs font-medium text-slate-300">Executive summary</label>
                      <textarea
                        rows={3}
                        value={editSummary}
                        onChange={(e) => setEditSummary(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-sm text-white"
                      />
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <label className="text-xs font-medium text-slate-300">
                          Strengths (one per line)
                        </label>
                        <textarea
                          rows={4}
                          value={editStrengths}
                          onChange={(e) => setEditStrengths(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-300">
                          Areas for improvement (one per line)
                        </label>
                        <textarea
                          rows={4}
                          value={editImprovements}
                          onChange={(e) => setEditImprovements(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-xs text-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="text-xs font-medium text-amber-300">
                        Private interviewer notes (NEVER shown to candidate)
                      </label>
                      <textarea
                        rows={3}
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-xs text-white"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="submit"
                        disabled={actionBusy === 'edit'}
                        className="cursor-pointer rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                      >
                        {actionBusy === 'edit' ? 'Saving...' : 'Save edits'}
                      </button>
                    </div>
                  </form>
                ) : null}

                {/* Summary & Methodology */}
                <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                  <h2 className="text-base font-semibold text-white">Summary</h2>
                  <p className="mt-2 text-sm leading-relaxed text-slate-300">
                    {activeReport.overallSummary}
                  </p>
                  {activeReport.scoringMethodology ? (
                    <p className="mt-3 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-400">
                      {activeReport.scoringMethodology}
                    </p>
                  ) : null}
                </section>

                {/* Skill-Wise Visualization */}
                {activeReport.skillBreakdown?.length > 0 ? (
                  <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                    <h2 className="text-base font-semibold text-white">Skill-Wise Breakdown</h2>
                    <div className="mt-4 space-y-3">
                      {activeReport.skillBreakdown.map((skill) => {
                        const val = skill.averageTechnicalScore;
                        const pct = val !== null && val !== undefined ? Math.max(0, Math.min(100, val * 10)) : 0;
                        return (
                          <div key={skill.category}>
                            <div className="flex justify-between text-xs">
                              <span className="font-medium capitalize text-slate-200">
                                {skill.category} ({skill.scoredCount}/{skill.questionCount} scored)
                              </span>
                              <span className="text-slate-300">
                                {val !== null && val !== undefined ? `${val}/10` : 'N/A'}
                              </span>
                            </div>
                            <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-slate-800">
                              <div
                                className="h-full rounded-full bg-sky-400 transition-all"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                {/* Strengths & Improvements */}
                <div className="grid gap-4 sm:grid-cols-2">
                  <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                    <h2 className="text-sm font-semibold text-emerald-300">Demonstrated Strengths</h2>
                    <ul className="mt-2.5 list-disc space-y-1.5 pl-5 text-sm text-slate-300">
                      {activeReport.strengths?.length ? (
                        activeReport.strengths.map((item, i) => <li key={i}>{item}</li>)
                      ) : (
                        <li className="list-none pl-0 text-slate-500">None recorded.</li>
                      )}
                    </ul>
                  </section>
                  <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                    <h2 className="text-sm font-semibold text-amber-300">Areas for Improvement</h2>
                    <ul className="mt-2.5 list-disc space-y-1.5 pl-5 text-sm text-slate-300">
                      {activeReport.areasForImprovement?.length ? (
                        activeReport.areasForImprovement.map((item, i) => <li key={i}>{item}</li>)
                      ) : (
                        <li className="list-none pl-0 text-slate-500">None recorded.</li>
                      )}
                    </ul>
                  </section>
                </div>

                {/* Personalized Learning Recommendations */}
                <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                  <h2 className="text-base font-semibold text-white">
                    Personalized Learning Recommendations
                  </h2>
                  <div className="mt-3 space-y-3">
                    {activeReport.learningRecommendations?.length ? (
                      activeReport.learningRecommendations.map((rec, i) => (
                        <div
                          key={i}
                          className="rounded-xl border border-slate-800 bg-slate-950/60 p-4"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-sm font-semibold text-slate-100">{rec.topic}</p>
                            <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] uppercase text-slate-300">
                              {rec.priority || 'medium'} priority
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-slate-400">{rec.rationale}</p>
                          <p className="mt-1.5 text-xs text-sky-200">
                            Next step: {rec.suggestedAction}
                          </p>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs text-slate-500">No learning recommendations recorded.</p>
                    )}
                  </div>
                </section>

                {/* Interviewer-ONLY Sections */}
                {isInterviewer ? (
                  <>
                    {activeReport.questionBreakdown?.length > 0 ? (
                      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                        <h2 className="text-base font-semibold text-white">
                          Question-by-Question Analysis (Interviewer Only)
                        </h2>
                        <div className="mt-3 space-y-3">
                          {activeReport.questionBreakdown.map((q) => (
                            <article
                              key={q.questionId}
                              className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-slate-100">{q.questionText}</span>
                                <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] uppercase text-slate-300">
                                  {q.category} · {q.difficulty} · {q.questionStatus}
                                </span>
                              </div>
                              <p className="mt-1.5 text-slate-300">
                                Technical: <strong>{q.technicalScore ?? 'N/A'}</strong> ·
                                Completeness: <strong>{q.completenessScore ?? 'N/A'}</strong> ·{' '}
                                {q.includedInScore ? 'Included in score' : 'Excluded from score'}
                                {q.overrideApplied ? ' · Override applied' : ''}
                              </p>
                              {q.answerSummary ? (
                                <p className="mt-1 text-slate-400">{q.answerSummary}</p>
                              ) : null}
                            </article>
                          ))}
                        </div>
                      </section>
                    ) : null}

                    {activeReport.supportingReferences?.length > 0 ? (
                      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                        <h2 className="text-base font-semibold text-white">
                          Supporting Transcript References
                        </h2>
                        <div className="mt-3 space-y-2">
                          {activeReport.supportingReferences.map((ref, i) => (
                            <blockquote
                              key={i}
                              className="rounded-lg border-l-2 border-sky-500/60 bg-slate-950/70 px-3.5 py-2 text-xs text-slate-300"
                            >
                              <span className="mr-2 font-mono text-[10px] text-slate-500">
                                {formatMs(ref.startMs)}
                              </span>
                              &ldquo;{ref.quote}&rdquo;
                            </blockquote>
                          ))}
                        </div>
                      </section>
                    ) : null}

                    {activeReport.interviewerNotes ? (
                      <section className="rounded-2xl border border-amber-500/25 bg-amber-500/5 p-5">
                        <h2 className="text-sm font-semibold text-amber-200">
                          Private Interviewer Notes
                        </h2>
                        <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-200">
                          {activeReport.interviewerNotes}
                        </p>
                      </section>
                    ) : null}
                  </>
                ) : null}

                {/* Limitations */}
                {activeReport.limitations?.length > 0 ? (
                  <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-5">
                    <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                      Limitations &amp; Uncertainty
                    </h2>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-400">
                      {activeReport.limitations.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </section>
                ) : null}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

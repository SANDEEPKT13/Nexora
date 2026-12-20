import { useEffect, useMemo, useRef, useState } from 'react';
import {
  evaluateAnswerRequest,
  listEvaluationsRequest,
  overrideEvaluationRequest,
  updateFollowUpStatusRequest,
} from '../api/evaluations.js';

const ASSESSMENT_STYLE = {
  correct: {
    label: 'Correct',
    cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
  },
  partially_correct: {
    label: 'Partially correct',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  incorrect: {
    label: 'Incorrect',
    cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
  },
  insufficient_evidence: {
    label: 'Insufficient evidence',
    cls: 'border-slate-600 bg-slate-800 text-slate-200',
  },
};

const FOLLOWUP_FOCUS_STYLE = {
  probe: 'text-sky-300',
  clarify: 'text-amber-300',
  deepen: 'text-emerald-300',
};

const AUTO_PAUSE_MS = 8000;
const MIN_AUTO_WORDS = 6;

function formatMs(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function countWords(text) {
  return (text || '').trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Interviewer-only Live Answer Evaluation & Follow-Up Suggestions panel (Module 9).
 *
 * Trigger modes:
 * - Manual (default): interviewer selects the question + optional answer-window segments
 *   and clicks "Evaluate Answer".
 * - Auto (optional, turn-based): waits for a quiet pause (~8s) after new finalized
 *   candidate segments, checks min word count & active consent, and skips unchanged windows.
 *   Never fires on every audio chunk!
 *
 * Integrity rule: Original AI assessments stay immutable; interviewer overrides and
 * notes save separately inside `interviewerOverride`.
 */
export function AnswerEvaluationSection({
  roomId,
  questionSet,
  consent,
  transcriptSegments = [],
  isCompleted,
  evaluations = [],
  evalStatus,
  onEvaluationsChange,
  onEvaluationUpsert,
}) {
  const questions = questionSet?.questions || [];
  const consentActive = consent?.overallState === 'active';

  const [selectedQuestionId, setSelectedQuestionId] = useState('');
  const [selectedSegmentIds, setSelectedSegmentIds] = useState([]);
  const [showWindowPicker, setShowWindowPicker] = useState(false);
  const [autoMode, setAutoMode] = useState(false);
  const [autoHint, setAutoHint] = useState('');
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState('');
  const [activeEvalId, setActiveEvalId] = useState(null);

  // Separate interviewer override & notes draft
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideStatus, setOverrideStatus] = useState('');
  const [overrideTech, setOverrideTech] = useState('');
  const [overrideComp, setOverrideComp] = useState('');
  const [overrideNotes, setOverrideNotes] = useState('');
  const [savingOverride, setSavingOverride] = useState(false);

  const lastAutoKeyRef = useRef('');
  const autoTimerRef = useRef(null);

  // Load evaluation history on room entry (interviewer only).
  useEffect(() => {
    let active = true;
    listEvaluationsRequest(roomId)
      .then((data) => {
        if (active && data.evaluations) {
          onEvaluationsChange?.(data.evaluations);
          if (data.evaluations.length > 0) {
            setActiveEvalId((prev) => prev || data.evaluations[0].id);
          }
        }
      })
      .catch(() => {
        // Non-blocking: normal interview continues if history cannot load.
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  // Default question selection to the first pending/asked question when available.
  useEffect(() => {
    if (!questions.length) return;
    if (!selectedQuestionId || !questions.some((q) => q.id === selectedQuestionId)) {
      setSelectedQuestionId(questions[0].id);
    }
  }, [questions, selectedQuestionId]);

  // Track latest evaluation when Socket.io pushes a new result.
  useEffect(() => {
    if (evaluations.length > 0 && !activeEvalId) {
      setActiveEvalId(evaluations[0].id);
    }
  }, [evaluations, activeEvalId]);

  const candidateSegments = useMemo(
    () =>
      transcriptSegments.filter(
        (s) => s.speakerRole === 'candidate' && s.status === 'completed' && s.text?.trim()
      ),
    [transcriptSegments]
  );

  const activeEval = useMemo(
    () => evaluations.find((e) => e.id === activeEvalId) || evaluations[0] || null,
    [evaluations, activeEvalId]
  );

  // Sync override draft when switching active evaluation.
  useEffect(() => {
    if (!activeEval) return;
    setOverrideStatus(activeEval.interviewerOverride?.status || '');
    setOverrideTech(
      activeEval.interviewerOverride?.technicalScore ?? ''
    );
    setOverrideComp(
      activeEval.interviewerOverride?.completenessScore ?? ''
    );
    setOverrideNotes(activeEval.interviewerOverride?.notes || '');
  }, [activeEval?.id, activeEval?.interviewerOverride?.updatedAt]);

  const runEvaluation = async ({ mode = 'manual', segmentIdsOverride = null, forceRefresh = false } = {}) => {
    if (!selectedQuestionId || !consentActive || evaluating || isCompleted) return;
    setError('');
    setEvaluating(true);
    try {
      const payload = {
        questionId: selectedQuestionId,
        triggerMode: mode,
        forceRefresh,
      };
      const idsToUse = segmentIdsOverride !== null ? segmentIdsOverride : selectedSegmentIds;
      if (idsToUse.length > 0) {
        payload.segmentIds = idsToUse;
      }

      const data = await evaluateAnswerRequest(roomId, payload);
      if (data.discarded) {
        setError('Evaluation result was discarded because consent was revoked.');
        return;
      }
      if (data.evaluation) {
        onEvaluationUpsert?.(data.evaluation);
        setActiveEvalId(data.evaluation.id);
      }
    } catch (err) {
      setError(
        err.normalized?.message ||
          'Answer evaluation failed. Your interview can continue normally.'
      );
    } finally {
      setEvaluating(false);
    }
  };

  // Optional turn-based automatic evaluation (debounced quiet-pause trigger).
  useEffect(() => {
    if (autoTimerRef.current) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }

    if (!autoMode || !consentActive || isCompleted || !selectedQuestionId || evaluating) {
      setAutoHint('');
      return undefined;
    }

    if (candidateSegments.length === 0) {
      setAutoHint('Waiting for candidate speech...');
      return undefined;
    }

    // Group trailing contiguous candidate segments since the last interviewer utterance.
    const trailing = [];
    for (let i = transcriptSegments.length - 1; i >= 0; i -= 1) {
      const seg = transcriptSegments[i];
      if (seg.status !== 'completed' || !seg.text?.trim()) continue;
      if (seg.speakerRole === 'interviewer' && trailing.length > 0) break;
      if (seg.speakerRole === 'candidate') trailing.unshift(seg);
    }

    const totalWords = trailing.reduce((sum, s) => sum + countWords(s.text), 0);
    if (totalWords < MIN_AUTO_WORDS) {
      setAutoHint(`Need at least ${MIN_AUTO_WORDS} words before auto-evaluating (${totalWords} captured).`);
      return undefined;
    }

    const autoKey = `${selectedQuestionId}:${trailing.map((s) => s.id).join(',')}`;
    if (autoKey === lastAutoKeyRef.current) {
      setAutoHint('Latest candidate turn already evaluated.');
      return undefined;
    }

    setAutoHint(`Turn-based pause timer armed (${AUTO_PAUSE_MS / 1000}s quiet window)...`);
    autoTimerRef.current = setTimeout(() => {
      lastAutoKeyRef.current = autoKey;
      setAutoHint('');
      runEvaluation({
        mode: 'auto',
        segmentIdsOverride: trailing.map((s) => s.id),
      });
    }, AUTO_PAUSE_MS);

    return () => {
      if (autoTimerRef.current) clearTimeout(autoTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoMode, consentActive, isCompleted, selectedQuestionId, transcriptSegments.length]);

  const toggleSegmentSelection = (segId) => {
    setSelectedSegmentIds((prev) =>
      prev.includes(segId) ? prev.filter((id) => id !== segId) : [...prev, segId]
    );
  };

  const handleSaveOverride = async (event) => {
    event.preventDefault();
    if (!activeEval) return;
    setSavingOverride(true);
    setError('');
    try {
      const payload = {
        status: overrideStatus || null,
        technicalScore: overrideTech === '' ? null : Number(overrideTech),
        completenessScore: overrideComp === '' ? null : Number(overrideComp),
        notes: overrideNotes,
      };
      const data = await overrideEvaluationRequest(roomId, activeEval.id, payload);
      if (data.evaluation) {
        onEvaluationUpsert?.(data.evaluation);
        setOverrideOpen(false);
      }
    } catch (err) {
      setError(err.normalized?.message || 'Failed to save interviewer notes.');
    } finally {
      setSavingOverride(false);
    }
  };

  const handleFollowUpStatus = async (followUp, nextStatus) => {
    if (!activeEval) return;
    setError('');
    try {
      const target = followUp.status === nextStatus ? 'pending' : nextStatus;
      const data = await updateFollowUpStatusRequest(
        roomId,
        activeEval.id,
        followUp.id,
        target
      );
      if (data.evaluation) {
        onEvaluationUpsert?.(data.evaluation);
      }
    } catch (err) {
      setError(err.normalized?.message || 'Failed to update follow-up status.');
    }
  };

  const isBusy = evaluating || evalStatus === 'processing';
  const badgeStyle = activeEval?.assessmentStatus
    ? ASSESSMENT_STYLE[activeEval.assessmentStatus] || ASSESSMENT_STYLE.insufficient_evidence
    : null;

  return (
    <div className="mt-5 border-t border-slate-800 pt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-white">Live Answer Evaluation</h3>
            <span className="rounded-full border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] font-medium text-slate-400">
              Advisory · Interviewer-only
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Scores are advisory aids grounded in transcript excerpts — never final hiring decisions.
          </p>
        </div>

        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 text-[11px] text-slate-300">
          <input
            type="checkbox"
            checked={autoMode}
            disabled={!consentActive || isCompleted || questions.length === 0}
            onChange={(e) => setAutoMode(e.target.checked)}
            className="accent-sky-400"
          />
          <span>Auto turn-based</span>
        </label>
      </div>

      {!consentActive ? (
        <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          Active dual consent from both participants is required before live answer evaluation can run.
        </div>
      ) : null}

      {questions.length === 0 ? (
        <p className="mt-3 text-xs text-slate-400">
          Generate an interview question set above before running live answer evaluation.
        </p>
      ) : (
        <div className="mt-3 space-y-2.5">
          <div className="flex flex-col gap-2 sm:flex-row">
            <select
              value={selectedQuestionId}
              onChange={(e) => setSelectedQuestionId(e.target.value)}
              disabled={isBusy}
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-sky-400"
            >
              {questions.map((q, idx) => (
                <option key={q.id} value={q.id}>
                  Q{idx + 1}: {q.questionText.slice(0, 95)}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => runEvaluation({ mode: 'manual' })}
              disabled={!consentActive || !selectedQuestionId || isBusy || isCompleted}
              className="cursor-pointer whitespace-nowrap rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isBusy ? 'Evaluating...' : 'Evaluate Answer'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <button
              type="button"
              onClick={() => setShowWindowPicker((v) => !v)}
              className="cursor-pointer font-medium text-sky-300 hover:text-sky-200"
            >
              {showWindowPicker ? 'Hide' : 'Adjust'} answer window (
              {selectedSegmentIds.length > 0
                ? `${selectedSegmentIds.length} selected`
                : 'latest candidate turn'}
              )
            </button>
            {autoHint ? <span className="text-slate-400">{autoHint}</span> : null}
          </div>

          {showWindowPicker ? (
            <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Select candidate transcript segments for this answer:</span>
                {selectedSegmentIds.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setSelectedSegmentIds([])}
                    className="cursor-pointer text-sky-300 hover:underline"
                  >
                    Reset to auto turn
                  </button>
                ) : null}
              </div>
              {candidateSegments.length === 0 ? (
                <p className="text-[11px] italic text-slate-500">No candidate transcript segments yet.</p>
              ) : (
                candidateSegments.map((seg) => (
                  <label
                    key={seg.id}
                    className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 text-[11px] text-slate-300 hover:bg-slate-900"
                  >
                    <input
                      type="checkbox"
                      checked={selectedSegmentIds.includes(seg.id)}
                      onChange={() => toggleSegmentSelection(seg.id)}
                      className="mt-0.5 accent-sky-400"
                    />
                    <span className="font-mono text-[10px] text-slate-500">{formatMs(seg.startMs)}</span>
                    <span className="line-clamp-2">{seg.text}</span>
                  </label>
                ))
              )}
            </div>
          ) : null}
        </div>
      )}

      {error ? (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </div>
      ) : null}

      {/* Active Evaluation Card */}
      {activeEval ? (
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {badgeStyle ? (
                  <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${badgeStyle.cls}`}>
                    {badgeStyle.label}
                  </span>
                ) : (
                  <span className="rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-200">
                    Failed
                  </span>
                )}
                <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] uppercase tracking-wide text-slate-400">
                  {activeEval.triggerMode}
                </span>
                {activeEval.interviewerOverride?.status || activeEval.interviewerOverride?.notes ? (
                  <span className="rounded-full border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-200">
                    Interviewer override saved
                  </span>
                ) : null}
              </div>
              <p className="text-xs font-medium text-slate-200">{activeEval.questionTextSnapshot}</p>
            </div>

            <div className="flex items-center gap-3 text-right">
              <div>
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Technical</p>
                <p className="text-sm font-semibold text-white">
                  {activeEval.technicalScore !== null && activeEval.technicalScore !== undefined
                    ? `${activeEval.technicalScore}/10`
                    : 'N/A'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Completeness</p>
                <p className="text-sm font-semibold text-white">
                  {activeEval.completenessScore !== null && activeEval.completenessScore !== undefined
                    ? `${activeEval.completenessScore}/10`
                    : 'N/A'}
                </p>
              </div>
            </div>
          </div>

          {activeEval.status === 'failed' ? (
            <p className="mt-3 text-xs text-rose-300">{activeEval.errorMessage || 'Evaluation failed.'}</p>
          ) : (
            <div className="mt-3 space-y-3 text-xs">
              <div>
                <p className="font-semibold text-slate-300">Answer summary</p>
                <p className="mt-0.5 text-slate-400">{activeEval.answerSummary}</p>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-3">
                <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
                  <p className="text-[11px] font-semibold text-emerald-300">Correct concepts</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
                    {activeEval.correctConcepts?.length ? (
                      activeEval.correctConcepts.map((c, i) => <li key={i}>{c}</li>)
                    ) : (
                      <li className="list-none pl-0 text-slate-500">None identified</li>
                    )}
                  </ul>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
                  <p className="text-[11px] font-semibold text-amber-300">Missing concepts</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
                    {activeEval.missingConcepts?.length ? (
                      activeEval.missingConcepts.map((c, i) => <li key={i}>{c}</li>)
                    ) : (
                      <li className="list-none pl-0 text-slate-500">None flagged</li>
                    )}
                  </ul>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
                  <p className="text-[11px] font-semibold text-rose-300">Misconceptions</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
                    {activeEval.misconceptions?.length ? (
                      activeEval.misconceptions.map((c, i) => <li key={i}>{c}</li>)
                    ) : (
                      <li className="list-none pl-0 text-slate-500">None detected</li>
                    )}
                  </ul>
                </div>
              </div>

              {activeEval.interviewerFeedback ? (
                <div>
                  <p className="font-semibold text-slate-300">Interviewer feedback</p>
                  <p className="mt-0.5 text-slate-300">{activeEval.interviewerFeedback}</p>
                </div>
              ) : null}

              {activeEval.supportingExcerpts?.length > 0 ? (
                <div>
                  <p className="font-semibold text-slate-300">Supporting transcript excerpts</p>
                  <div className="mt-1 space-y-1">
                    {activeEval.supportingExcerpts.map((ex, i) => (
                      <blockquote
                        key={i}
                        className="rounded-lg border-l-2 border-sky-500/60 bg-slate-900/70 px-3 py-1.5 text-[11px] text-slate-300"
                      >
                        <span className="mr-2 font-mono text-[10px] text-slate-500">
                          {formatMs(ex.startMs)}
                        </span>
                        &ldquo;{ex.quote}&rdquo;
                      </blockquote>
                    ))}
                  </div>
                </div>
              ) : null}

              {activeEval.followUpItems?.length > 0 ? (
                <div>
                  <p className="font-semibold text-slate-300">Suggested follow-up questions</p>
                  <div className="mt-1.5 space-y-2">
                    {activeEval.followUpItems.map((fu) => (
                      <div
                        key={fu.id}
                        className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/50 p-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-xs text-slate-100">{fu.text}</p>
                          <p className="mt-0.5 text-[11px] text-slate-400">
                            <span className={`font-medium uppercase ${FOLLOWUP_FOCUS_STYLE[fu.focus] || 'text-slate-400'}`}>
                              {fu.focus}
                            </span>
                            {' · '}
                            {fu.rationale}
                          </p>
                        </div>
                        <div className="flex gap-1">
                          {['asked', 'saved', 'skipped'].map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => handleFollowUpStatus(fu, st)}
                              className={`cursor-pointer rounded border px-2 py-0.5 text-[10px] capitalize transition ${
                                fu.status === st
                                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-200'
                                  : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-white'
                              }`}
                            >
                              {st}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {(activeEval.limitations?.length > 0 || activeEval.warnings?.length > 0) ? (
                <div className="rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2 text-[11px] text-slate-400">
                  <p className="font-semibold text-slate-300">Limitations &amp; uncertainty</p>
                  <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                    {[...(activeEval.limitations || []), ...(activeEval.warnings || [])].map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2.5 text-[10px] text-slate-500">
                <span>
                  {activeEval.modelUsed || 'fast-tier'} · {activeEval.promptVersion || 'eval-v1'} ·{' '}
                  {activeEval.executionTimeMs || 0}ms · {activeEval.tokenUsage?.totalTokens || 0} tokens
                </span>
                <button
                  type="button"
                  onClick={() => setOverrideOpen((v) => !v)}
                  className="cursor-pointer text-xs font-medium text-sky-300 hover:text-sky-200"
                >
                  {overrideOpen ? 'Close override' : 'Interviewer notes / override'}
                </button>
              </div>

              {overrideOpen ? (
                <form
                  onSubmit={handleSaveOverride}
                  className="space-y-2.5 rounded-lg border border-sky-500/25 bg-slate-900/80 p-3"
                >
                  <p className="text-[11px] text-slate-400">
                    Your notes and overrides are stored <strong className="text-slate-200">separately</strong> — the original AI assessment above remains preserved.
                  </p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <select
                      value={overrideStatus}
                      onChange={(e) => setOverrideStatus(e.target.value)}
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100"
                    >
                      <option value="">Keep AI status</option>
                      <option value="correct">Correct</option>
                      <option value="partially_correct">Partially correct</option>
                      <option value="incorrect">Incorrect</option>
                      <option value="insufficient_evidence">Insufficient evidence</option>
                    </select>
                    <input
                      type="number"
                      min="0"
                      max="10"
                      step="0.5"
                      value={overrideTech}
                      onChange={(e) => setOverrideTech(e.target.value)}
                      placeholder="Tech score (0-10)"
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100"
                    />
                    <input
                      type="number"
                      min="0"
                      max="10"
                      step="0.5"
                      value={overrideComp}
                      onChange={(e) => setOverrideComp(e.target.value)}
                      placeholder="Complete score (0-10)"
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <textarea
                    rows={2}
                    value={overrideNotes}
                    onChange={(e) => setOverrideNotes(e.target.value)}
                    placeholder="Private interviewer notes..."
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingOverride}
                      className="cursor-pointer rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                    >
                      {savingOverride ? 'Saving...' : 'Save override'}
                    </button>
                  </div>
                </form>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      {/* History Strip */}
      {evaluations.length > 1 ? (
        <div className="mt-3">
          <p className="text-[11px] font-medium text-slate-400">
            Evaluation history ({evaluations.length})
          </p>
          <div className="mt-1.5 flex gap-1.5 overflow-x-auto pb-1">
            {evaluations.map((ev) => {
              const style = ev.assessmentStatus ? ASSESSMENT_STYLE[ev.assessmentStatus] : null;
              const selected = ev.id === activeEval?.id;
              return (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => setActiveEvalId(ev.id)}
                  className={`cursor-pointer whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] transition ${
                    selected
                      ? 'border-sky-400/60 bg-sky-500/15 text-sky-200'
                      : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-white'
                  }`}
                >
                  {style ? style.label : 'Failed'} ·{' '}
                  {ev.technicalScore !== null && ev.technicalScore !== undefined
                    ? `${ev.technicalScore}/10`
                    : 'N/A'}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

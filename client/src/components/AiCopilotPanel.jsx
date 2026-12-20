import { useEffect, useMemo, useState } from 'react';
import {
  deleteQuestionRequest,
  generateQuestionsRequest,
  getLatestQuestionsRequest,
  reorderQuestionsRequest,
  updateAiPermissionRequest,
  updateQuestionRequest,
} from '../api/questions.js';
import { AnswerEvaluationSection } from './AnswerEvaluationSection.jsx';

const CATEGORY_LABELS = {
  technical: 'Technical',
  'problem-solving': 'Problem-Solving',
  'project-based': 'Project-Based',
  behavioral: 'Behavioral',
};

const CATEGORY_ORDER = ['technical', 'problem-solving', 'project-based', 'behavioral'];

const DIFFICULTY_STYLES = {
  easy: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200',
  medium: 'border-amber-500/35 bg-amber-500/10 text-amber-200',
  hard: 'border-rose-500/35 bg-rose-500/10 text-rose-200',
};

const PERMISSION_BADGE = {
  pending: { label: 'Permission pending', cls: 'border-slate-700 bg-slate-900 text-slate-300' },
  granted: { label: 'Permission granted', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200' },
  revoked: { label: 'Permission revoked', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200' },
};

/**
 * Role-aware AI Copilot panel:
 * - Candidates see ONLY the explicit permission request/status control.
 * - Interviewers manage personalized AI-generated questions, rubrics, and follow-ups.
 */
export function AiCopilotPanel({
  room,
  isCompleted,
  questionSet,
  onQuestionSetChange,
  onPermissionChange,
  consent,
  transcriptSegments,
  evaluations,
  evalStatus,
  onEvaluationsChange,
  onEvaluationUpsert,
}) {
  const isInterviewer = room.myRole === 'interviewer';
  const permissionStatus = room.aiQuestionPermission?.status || 'pending';

  // Candidate state
  const [updatingPerm, setUpdatingPerm] = useState(false);
  const [permError, setPermError] = useState('');

  // Interviewer state
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const [requestedCount, setRequestedCount] = useState(12);
  const [difficulty, setDifficulty] = useState('mixed');
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [expandedFollowUps, setExpandedFollowUps] = useState({});
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState({
    questionText: '',
    rationale: '',
    evaluationRubric: '',
    expectedText: '',
  });

  useEffect(() => {
    if (!isInterviewer) return undefined;
    let active = true;
    setLoading(true);
    getLatestQuestionsRequest(room.id)
      .then((data) => {
        if (active) {
          onQuestionSetChange(data.questionSet || null);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err.normalized?.message || 'Unable to load generated questions.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // Intentionally load when entering a room as interviewer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.id, isInterviewer]);

  const groupedQuestions = useMemo(() => {
    const questions = questionSet?.questions || [];
    const groups = new Map();
    for (const cat of CATEGORY_ORDER) groups.set(cat, []);
    for (const q of questions) {
      if (!groups.has(q.category)) groups.set(q.category, []);
      groups.get(q.category).push(q);
    }
    return CATEGORY_ORDER.map((cat) => ({
      category: cat,
      label: CATEGORY_LABELS[cat] || cat,
      items: groups.get(cat) || [],
    })).filter((g) => g.items.length > 0);
  }, [questionSet?.questions]);

  const handlePermissionDecision = async (decision) => {
    setPermError('');
    setUpdatingPerm(true);
    try {
      const data = await updateAiPermissionRequest(room.id, decision);
      onPermissionChange?.(data.aiQuestionPermission);
    } catch (err) {
      setPermError(err.normalized?.message || 'Failed to update permission.');
    } finally {
      setUpdatingPerm(false);
    }
  };

  const handleGenerate = async () => {
    setConfirmRegen(false);
    setError('');
    setGenerating(true);
    try {
      const data = await generateQuestionsRequest(room.id, {
        requestedCount: Number(requestedCount),
        difficulty,
      });
      onQuestionSetChange(data.questionSet);
    } catch (err) {
      setError(
        err.normalized?.message ||
          'Failed to generate questions. Your interview can continue normally.'
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleStatusToggle = async (question, status) => {
    setError('');
    try {
      const nextStatus = question.status === status ? 'pending' : status;
      const data = await updateQuestionRequest(room.id, question.id, { status: nextStatus });
      onQuestionSetChange(data.questionSet);
    } catch (err) {
      setError(err.normalized?.message || 'Failed to update question status.');
    }
  };

  const startEdit = (q) => {
    setEditingId(q.id);
    setEditDraft({
      questionText: q.questionText,
      rationale: q.rationale,
      evaluationRubric: q.evaluationRubric,
      expectedText: (q.expectedAnswerPoints || []).join('\n'),
    });
  };

  const handleSaveEdit = async (questionId) => {
    setError('');
    const expectedAnswerPoints = editDraft.expectedText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    try {
      const data = await updateQuestionRequest(room.id, questionId, {
        questionText: editDraft.questionText.trim(),
        rationale: editDraft.rationale.trim(),
        evaluationRubric: editDraft.evaluationRubric.trim(),
        ...(expectedAnswerPoints.length > 0 ? { expectedAnswerPoints } : {}),
      });
      onQuestionSetChange(data.questionSet);
      setEditingId(null);
    } catch (err) {
      setError(
        err.normalized?.details?.[0]?.message ||
          err.normalized?.message ||
          'Failed to save question edit.'
      );
    }
  };

  const handleDelete = async (questionId) => {
    setError('');
    try {
      const data = await deleteQuestionRequest(room.id, questionId);
      onQuestionSetChange(data.questionSet);
    } catch (err) {
      setError(err.normalized?.message || 'Failed to delete question.');
    }
  };

  const handleMove = async (questionId, direction) => {
    const all = questionSet?.questions || [];
    const index = all.findIndex((q) => q.id === questionId);
    const swapIndex = index + direction;
    if (index < 0 || swapIndex < 0 || swapIndex >= all.length) return;

    const orderedIds = all.map((q) => q.id);
    const [moved] = orderedIds.splice(index, 1);
    orderedIds.splice(swapIndex, 0, moved);

    setError('');
    try {
      const data = await reorderQuestionsRequest(room.id, orderedIds);
      onQuestionSetChange(data.questionSet);
    } catch (err) {
      setError(err.normalized?.message || 'Failed to reorder questions.');
    }
  };

  const permBadge = PERMISSION_BADGE[permissionStatus] || PERMISSION_BADGE.pending;

  // --- CANDIDATE VIEW (never accesses or renders AI-generated questions) ---
  if (!isInterviewer) {
    return (
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-400">
            AI Resume Analysis Permission
          </p>
          <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${permBadge.cls}`}>
            {permBadge.label}
          </span>
        </div>

        <p className="mt-2 text-sm leading-relaxed text-slate-300">
          Allow NEXORA to send your minimized resume text (contact details redacted) and role
          profile to an external AI model so the interviewer can generate tailored interview
          questions. This permission covers resume analysis only — live audio transcription and
          answer evaluation require separate dual consent in the Live Transcription panel above.
        </p>

        {permError ? (
          <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {permError}
          </div>
        ) : null}

        {!isCompleted ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {permissionStatus !== 'granted' ? (
              <button
                type="button"
                onClick={() => handlePermissionDecision('grant')}
                disabled={updatingPerm}
                className="cursor-pointer rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
              >
                {updatingPerm ? 'Saving...' : 'Allow AI analysis'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handlePermissionDecision('revoke')}
                disabled={updatingPerm}
                className="cursor-pointer rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-medium text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-60"
              >
                {updatingPerm ? 'Updating...' : 'Revoke permission'}
              </button>
            )}
          </div>
        ) : null}
      </section>
    );
  }

  // --- INTERVIEWER-ONLY AI COPILOT VIEW ---
  const isProcessing = generating || questionSet?.status === 'processing';
  const canGenerate = !isCompleted && permissionStatus === 'granted' && !isProcessing;

  return (
    <section className="rounded-2xl border border-sky-500/25 bg-sky-950/15 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-400">
            Interviewer-Only AI Copilot
          </p>
          <h2 className="mt-1 text-base font-semibold text-white">
            Personalized Interview Questions
          </h2>
        </div>
        <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${permBadge.cls}`}>
          Candidate: {permBadge.label}
        </span>
      </div>

      {/* Controls */}
      <div className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
        <div>
          <label htmlFor="qgen-count" className="block text-[11px] text-slate-400">
            Count (10–15)
          </label>
          <select
            id="qgen-count"
            value={requestedCount}
            onChange={(e) => setRequestedCount(Number(e.target.value))}
            disabled={isProcessing}
            className="mt-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
          >
            {[10, 11, 12, 13, 14, 15].map((n) => (
              <option key={n} value={n}>
                {n} questions
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="qgen-diff" className="block text-[11px] text-slate-400">
            Difficulty
          </label>
          <select
            id="qgen-diff"
            value={difficulty}
            onChange={(e) => setDifficulty(e.target.value)}
            disabled={isProcessing}
            className="mt-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
          >
            <option value="mixed">Mixed</option>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
        </div>

        <button
          type="button"
          onClick={() => {
            if (questionSet?.status === 'completed' && questionSet.questions?.length > 0) {
              setConfirmRegen(true);
            } else {
              handleGenerate();
            }
          }}
          disabled={!canGenerate}
          className="cursor-pointer rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isProcessing
            ? 'Generating...'
            : questionSet?.status === 'completed'
              ? 'Regenerate set'
              : 'Generate questions'}
        </button>

        {permissionStatus !== 'granted' ? (
          <p className="text-[11px] text-amber-300">
            Waiting for candidate to grant AI analysis permission.
          </p>
        ) : null}
      </div>

      {confirmRegen ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          <span>Generate a new version? Current edits remain archived as an older version.</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmRegen(false)}
              className="cursor-pointer rounded border border-amber-400/30 px-2.5 py-1 text-[11px]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleGenerate}
              className="cursor-pointer rounded bg-amber-400 px-2.5 py-1 text-[11px] font-semibold text-slate-950"
            >
              Confirm regenerate
            </button>
          </div>
        </div>
      ) : null}

      {error || questionSet?.status === 'failed' ? (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
        >
          {error || questionSet?.errorMessage || 'Question generation failed.'}
        </div>
      ) : null}

      {questionSet?.isStale ? (
        <div className="mt-3 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
          Resume or preparation details changed after v{questionSet.version} was generated.
          Consider regenerating to reflect the latest context.
        </div>
      ) : null}

      {loading ? (
        <p className="mt-4 text-xs text-slate-400">Loading question set...</p>
      ) : null}

      {questionSet?.status === 'completed' && questionSet.questions?.length > 0 ? (
        <div className="mt-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>
              Version v{questionSet.version} · {questionSet.questions.length} questions · Model:{' '}
              <code className="text-slate-200">{questionSet.modelUsed || 'configured'}</code> ·
              Prompt: <code className="text-slate-200">{questionSet.promptVersion}</code>
            </span>
            <span>
              {questionSet.executionTimeMs}ms
              {questionSet.tokenUsage?.totalTokens
                ? ` · ${questionSet.tokenUsage.totalTokens} tokens`
                : ''}
            </span>
          </div>

          {groupedQuestions.map((group) => (
            <div key={group.category} className="space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-300">
                {group.label} ({group.items.length})
              </h3>

              {group.items.map((q) => {
                const isEditing = editingId === q.id;
                const followOpen = Boolean(expandedFollowUps[q.id]);
                const allIndex = questionSet.questions.findIndex((item) => item.id === q.id);

                return (
                  <article
                    key={q.id}
                    className={`rounded-xl border p-4 transition ${
                      q.status === 'asked'
                        ? 'border-emerald-500/35 bg-emerald-950/15'
                        : q.status === 'skipped'
                          ? 'border-slate-800 bg-slate-950/30 opacity-65'
                          : 'border-slate-800 bg-slate-950/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span
                          className={`rounded-full border px-2 py-0.5 font-medium capitalize ${
                            DIFFICULTY_STYLES[q.difficulty] || DIFFICULTY_STYLES.medium
                          }`}
                        >
                          {q.difficulty}
                        </span>
                        <span className="rounded-full border border-slate-700 px-2 py-0.5 text-slate-300">
                          Ref: {q.relevantReference}
                        </span>
                        {q.status !== 'pending' ? (
                          <span className="rounded-full bg-slate-800 px-2 py-0.5 font-medium uppercase text-slate-200">
                            {q.status}
                          </span>
                        ) : null}
                      </div>

                      {!isCompleted ? (
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleStatusToggle(q, 'asked')}
                            className={`cursor-pointer rounded px-2 py-1 text-[11px] font-medium ${
                              q.status === 'asked'
                                ? 'bg-emerald-500 text-slate-950'
                                : 'border border-slate-700 text-slate-300 hover:border-emerald-400/50'
                            }`}
                          >
                            Asked
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStatusToggle(q, 'skipped')}
                            className={`cursor-pointer rounded px-2 py-1 text-[11px] font-medium ${
                              q.status === 'skipped'
                                ? 'bg-amber-400 text-slate-950'
                                : 'border border-slate-700 text-slate-300 hover:border-amber-400/50'
                            }`}
                          >
                            Skip
                          </button>
                          <button
                            type="button"
                            title="Move up"
                            disabled={allIndex <= 0}
                            onClick={() => handleMove(q.id, -1)}
                            className="cursor-pointer rounded border border-slate-700 px-1.5 py-1 text-[11px] text-slate-300 disabled:opacity-30"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            title="Move down"
                            disabled={allIndex >= questionSet.questions.length - 1}
                            onClick={() => handleMove(q.id, 1)}
                            className="cursor-pointer rounded border border-slate-700 px-1.5 py-1 text-[11px] text-slate-300 disabled:opacity-30"
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            onClick={() => (isEditing ? setEditingId(null) : startEdit(q))}
                            className="cursor-pointer rounded border border-slate-700 px-2 py-1 text-[11px] text-sky-300"
                          >
                            {isEditing ? 'Close' : 'Edit'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(q.id)}
                            className="cursor-pointer rounded border border-slate-700 px-2 py-1 text-[11px] text-rose-300"
                          >
                            Del
                          </button>
                        </div>
                      ) : null}
                    </div>

                    {isEditing ? (
                      <div className="mt-3 space-y-2.5 text-xs">
                        <textarea
                          rows={2}
                          value={editDraft.questionText}
                          onChange={(e) =>
                            setEditDraft((d) => ({ ...d, questionText: e.target.value }))
                          }
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-white"
                        />
                        <input
                          type="text"
                          value={editDraft.rationale}
                          onChange={(e) =>
                            setEditDraft((d) => ({ ...d, rationale: e.target.value }))
                          }
                          placeholder="Reason for asking"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
                        />
                        <textarea
                          rows={2}
                          value={editDraft.evaluationRubric}
                          onChange={(e) =>
                            setEditDraft((d) => ({ ...d, evaluationRubric: e.target.value }))
                          }
                          placeholder="Evaluation rubric"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-white"
                        />
                        <textarea
                          rows={2}
                          value={editDraft.expectedText}
                          onChange={(e) =>
                            setEditDraft((d) => ({ ...d, expectedText: e.target.value }))
                          }
                          placeholder="Expected answer points (one per line)"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-white"
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(q.id)}
                          className="cursor-pointer rounded-lg bg-sky-500 px-3 py-1.5 font-semibold text-slate-950"
                        >
                          Save changes
                        </button>
                      </div>
                    ) : (
                      <>
                        <p className="mt-2.5 text-sm font-medium leading-relaxed text-white">
                          {q.questionText}
                        </p>
                        <p className="mt-1.5 text-xs text-slate-400">
                          <strong className="text-slate-300">Why ask:</strong> {q.rationale}
                        </p>

                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
                            <p className="text-[11px] font-semibold text-emerald-300">
                              Expected Answer Points
                            </p>
                            <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-slate-300">
                              {(q.expectedAnswerPoints || []).map((pt, idx) => (
                                <li key={idx}>{pt}</li>
                              ))}
                            </ul>
                          </div>
                          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
                            <p className="text-[11px] font-semibold text-sky-300">
                              Evaluation Rubric
                            </p>
                            <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                              {q.evaluationRubric}
                            </p>
                          </div>
                        </div>

                        {q.followUpQuestions?.length > 0 ? (
                          <div className="mt-3">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedFollowUps((prev) => ({
                                  ...prev,
                                  [q.id]: !prev[q.id],
                                }))
                              }
                              className="cursor-pointer text-xs font-medium text-sky-300 hover:text-sky-200"
                            >
                              {followOpen ? 'Hide' : 'Show'} follow-up questions (
                              {q.followUpQuestions.length})
                            </button>
                            {followOpen ? (
                              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-slate-300">
                                {q.followUpQuestions.map((fu, idx) => (
                                  <li key={idx}>{fu}</li>
                                ))}
                              </ul>
                            ) : null}
                          </div>
                        ) : null}
                      </>
                    )}
                  </article>
                );
              })}
            </div>
          ))}
        </div>
      ) : !loading && !isProcessing ? (
        <p className="mt-4 text-xs text-slate-400">
          No question set generated yet. Once the candidate grants permission, click{' '}
          <strong className="text-slate-200">Generate questions</strong> above.
        </p>
      ) : null}

      {/* Module 9 — Interviewer-only Live Answer Evaluation & Follow-Up Suggestions */}
      <AnswerEvaluationSection
        roomId={room.id}
        questionSet={questionSet}
        consent={consent}
        transcriptSegments={transcriptSegments}
        isCompleted={isCompleted}
        evaluations={evaluations}
        evalStatus={evalStatus}
        onEvaluationsChange={onEvaluationsChange}
        onEvaluationUpsert={onEvaluationUpsert}
      />
    </section>
  );
}

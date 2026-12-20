import { useEffect, useRef, useState } from 'react';
import {
  deleteTranscriptRequest,
  updateConsentRequest,
} from '../api/transcription.js';

const CAPTURE_BADGE = {
  waiting: { label: 'Waiting for consent', cls: 'border-slate-700 bg-slate-900 text-slate-300' },
  active: { label: 'Active · Transcribing', cls: 'border-rose-400/50 bg-rose-500/20 text-rose-200' },
  paused: { label: 'Paused (Muted / Off call)', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200' },
  stopped: { label: 'Stopped', cls: 'border-slate-700 bg-slate-900 text-slate-400' },
  failed: { label: 'Failed', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200' },
};

function formatTimestamp(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Dual-consent control + live chronological transcript panel.
 * Separate from Module 7's resume-analysis permission.
 */
export function ConsentAndTranscriptPanel({
  room,
  user,
  consent,
  segments,
  captureStatus,
  captureError,
  isCompleted,
  onConsentChange,
  onTranscriptCleared,
}) {
  const myRole = room.myRole;
  const myDecision = consent?.[myRole]?.status || 'pending';
  const otherRole = myRole === 'interviewer' ? 'candidate' : 'interviewer';
  const otherDecision = consent?.[otherRole]?.status || 'pending';
  const overallState = consent?.overallState || 'pending';

  const [submitting, setSubmitting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const endRef = useRef(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [segments.length]);

  const handleDecision = async (decision) => {
    setError('');
    setSubmitting(true);
    try {
      const data = await updateConsentRequest(room.id, decision);
      onConsentChange?.(data.consent);
    } catch (err) {
      setError(err.normalized?.message || 'Unable to update transcription consent.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteTranscript = async () => {
    setError('');
    setDeleting(true);
    try {
      await deleteTranscriptRequest(room.id);
      onTranscriptCleared?.();
      setConfirmDelete(false);
    } catch (err) {
      setError(err.normalized?.message || 'Failed to delete transcript.');
    } finally {
      setDeleting(false);
    }
  };

  const badge = CAPTURE_BADGE[captureStatus] || CAPTURE_BADGE.waiting;

  // --- CANDIDATE VIEW: minimal consent button only (no transcript panel) ---
  if (myRole !== 'interviewer') {
    if (isCompleted) return null;
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3">
        <span className="text-xs text-slate-300">
          {myDecision === 'granted'
            ? 'Consent granted for transcription & AI interview assistance'
            : 'Allow live transcription & AI interview assistance'}
        </span>

        <div className="flex items-center gap-2">
          {error ? <span className="text-[11px] text-rose-300">{error}</span> : null}
          {myDecision !== 'granted' ? (
            <button
              type="button"
              onClick={() => handleDecision('grant')}
              disabled={submitting}
              className="cursor-pointer rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
            >
              {submitting ? 'Saving...' : 'Grant transcript consent'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleDecision('revoke')}
              disabled={submitting}
              className="cursor-pointer rounded-lg border border-rose-500/50 bg-rose-500/15 px-3.5 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-60"
            >
              {submitting ? 'Stopping...' : 'Revoke consent'}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3.5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-rose-300">
            Dual-Consent Live Transcription
          </p>
          <h2 className="mt-1 text-base font-semibold text-white">
            Speech-to-Text Transcript
          </h2>
        </div>

        <span
          className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-medium ${badge.cls}`}
        >
          {captureStatus === 'active' ? (
            <span className="h-2 w-2 animate-pulse rounded-full bg-rose-400" />
          ) : null}
          {badge.label}
        </span>
      </div>

      {/* Consent disclosure & controls */}
      <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-xs leading-relaxed text-slate-300">
        <p>
          <strong className="text-white">Consent Disclosure</strong>{' '}
          <span className="text-slate-500">
            (Policy {consent?.policyVersion || 'consent-v1.0'} · Retained{' '}
            {consent?.retentionDays || 30} days):
          </span>{' '}
          When <strong>both</strong> participants consent, each browser captures short (~5s)
          chunks of its <em>own</em> microphone audio (respecting mute) and sends them to
          Groq Whisper for chunked transcription. Raw audio is not permanently stored.
        </p>
        <p className="mt-1.5 text-[11px] text-slate-400">
          Either participant may revoke consent at any time — capture stops immediately and
          in-flight results are discarded while your WebRTC call continues normally. Revoking
          consent cannot retroactively delete audio already processed by the external STT provider.
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px]">
          <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1">
            You ({myRole}): <strong className="capitalize text-white">{myDecision}</strong>
          </span>
          <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1">
            Peer ({otherRole}): <strong className="capitalize text-white">{otherDecision}</strong>
          </span>
          <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1">
            Session: <strong className="capitalize text-sky-300">{overallState}</strong>
          </span>
        </div>

        {!isCompleted ? (
          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            {myDecision !== 'granted' ? (
              <>
                <button
                  type="button"
                  onClick={() => handleDecision('grant')}
                  disabled={submitting}
                  className="cursor-pointer rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                >
                  {submitting ? 'Saving...' : 'Grant transcription consent'}
                </button>
                {myDecision !== 'denied' ? (
                  <button
                    type="button"
                    onClick={() => handleDecision('deny')}
                    disabled={submitting}
                    className="cursor-pointer rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-60"
                  >
                    Deny
                  </button>
                ) : null}
              </>
            ) : (
              <button
                type="button"
                onClick={() => handleDecision('revoke')}
                disabled={submitting}
                className="cursor-pointer rounded-lg border border-rose-500/50 bg-rose-500/15 px-3.5 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-60"
              >
                {submitting ? 'Stopping...' : 'Revoke consent & stop transcription'}
              </button>
            )}
          </div>
        ) : null}
      </div>

      {error || captureError ? (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200"
        >
          {error || captureError}
        </div>
      ) : null}

      {/* Live transcript stream */}
      <div className="mt-4 flex items-center justify-between">
        <span className="text-xs font-medium text-slate-300">
          Transcript Segments ({segments.length})
        </span>
        {segments.length > 0 ? (
          confirmDelete ? (
            <div className="flex items-center gap-2 text-[11px]">
              <span className="text-rose-200">Delete all segments?</span>
              <button
                type="button"
                onClick={handleDeleteTranscript}
                disabled={deleting}
                className="cursor-pointer rounded bg-rose-500 px-2 py-0.5 font-semibold text-white"
              >
                {deleting ? 'Deleting...' : 'Confirm'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="cursor-pointer rounded border border-slate-700 px-2 py-0.5 text-slate-300"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="cursor-pointer text-[11px] text-rose-300 hover:text-rose-200"
            >
              Delete transcript
            </button>
          )
        ) : null}
      </div>

      <div className="mt-2 max-h-64 space-y-2 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/60 p-3">
        {segments.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            {overallState === 'active'
              ? 'Listening for speech... (~5s chunked transcription).'
              : 'No transcript segments yet. Both participants must grant consent to begin.'}
          </p>
        ) : (
          segments.map((seg) => {
            const isSelf = seg.speakerId === user?.id;
            return (
              <div
                key={seg.id}
                className={`rounded-lg border px-3 py-2 text-xs ${
                  seg.status === 'failed'
                    ? 'border-amber-500/30 bg-amber-500/5 text-amber-200'
                    : seg.speakerRole === 'interviewer'
                      ? 'border-sky-500/25 bg-sky-950/25 text-slate-100'
                      : 'border-emerald-500/25 bg-emerald-950/20 text-slate-100'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>
                    <strong
                      className={
                        seg.speakerRole === 'interviewer'
                          ? 'text-sky-300'
                          : 'text-emerald-300'
                      }
                    >
                      {seg.speakerName}
                      {isSelf ? ' (You)' : ''}
                    </strong>{' '}
                    · <span className="capitalize">{seg.speakerRole}</span>
                  </span>
                  <span className="font-mono text-[10px]">
                    {formatTimestamp(seg.startMs)}
                  </span>
                </div>
                <p className="mt-1 leading-relaxed">
                  {seg.status === 'failed'
                    ? seg.errorMessage || 'Unable to transcribe this audio segment.'
                    : seg.text}
                </p>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>
    </section>
  );
}

import { useEffect, useRef, useState } from 'react';
import {
  deleteRoomFileRequest,
  downloadAuthorizedFile,
  getExtractedResumeRequest,
  parseResumeRequest,
  updatePreparationRequest,
  uploadCandidateResumeRequest,
  uploadSharedFileRequest,
} from '../api/files.js';
import { formatBytes } from '../utils/formatBytes.js';

const PARSE_STATUS_STYLES = {
  pending: 'border-slate-700 bg-slate-900 text-slate-300',
  processing: 'border-sky-400/40 bg-sky-500/15 text-sky-200',
  completed: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
  failed: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
};

const PARSE_STATUS_LABELS = {
  pending: 'Not parsed',
  processing: 'Parsing...',
  completed: 'Parsed',
  failed: 'Parse failed',
};

const EXPERIENCE_OPTIONS = [
  { value: '', label: 'Select level' },
  { value: 'intern', label: 'Intern' },
  { value: 'junior', label: 'Junior (0–2 yrs)' },
  { value: 'mid', label: 'Mid-level (2–5 yrs)' },
  { value: 'senior', label: 'Senior (5–8 yrs)' },
  { value: 'staff', label: 'Staff (8+ yrs)' },
  { value: 'lead', label: 'Lead / Principal' },
];

const SHARED_ACCEPT = '.pdf,.docx,.txt,.png,.jpg,.jpeg';

function formatTime(isoDate) {
  if (!isoDate) return '';
  return new Date(isoDate).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function FilesAndPrepPanel({
  room,
  user,
  files,
  activeResume,
  isCompleted,
  onFileUploaded,
  onResumeUpdated,
  onFileDeleted,
  onPreparationUpdated,
}) {
  const isCandidate = room.myRole === 'candidate';
  const isInterviewer = room.myRole === 'interviewer';

  const [tab, setTab] = useState('resume'); // resume | prep | files
  const [dragActive, setDragActive] = useState(false);

  // Upload states
  const [uploadingShared, setUploadingShared] = useState(false);
  const [sharedProgress, setSharedProgress] = useState(0);
  const [uploadingResume, setUploadingResume] = useState(false);
  const [resumeProgress, setResumeProgress] = useState(0);
  const [panelError, setPanelError] = useState('');
  const [panelNotice, setPanelNotice] = useState('');

  // Module 6 — Resume parsing & extracted text preview state
  const [parsingResume, setParsingResume] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState(null);

  // Preparation form state synced from server room payload
  const [expLevel, setExpLevel] = useState(room.preparation?.candidateExperienceLevel || '');
  const [skillsText, setSkillsText] = useState(
    (room.preparation?.candidateSkills || []).join(', ')
  );
  const [summary, setSummary] = useState(room.preparation?.candidateSummary || '');
  const [jobDescription, setJobDescription] = useState(room.preparation?.jobDescription || '');
  const [savingPrep, setSavingPrep] = useState(false);

  const sharedInputRef = useRef(null);
  const resumeInputRef = useRef(null);

  useEffect(() => {
    setExpLevel(room.preparation?.candidateExperienceLevel || '');
    setSkillsText((room.preparation?.candidateSkills || []).join(', '));
    setSummary(room.preparation?.candidateSummary || '');
    setJobDescription(room.preparation?.jobDescription || '');
  }, [room.preparation]);

  // Clear stale preview whenever the active resume is replaced or deleted.
  useEffect(() => {
    setPreviewOpen(false);
    setPreviewData(null);
  }, [activeResume?.id]);

  const showNotice = (msg) => {
    setPanelNotice(msg);
    setTimeout(() => setPanelNotice((prev) => (prev === msg ? '' : prev)), 2500);
  };

  const handleSharedUpload = async (file) => {
    if (!file || isCompleted) return;
    setPanelError('');
    setUploadingShared(true);
    setSharedProgress(0);
    try {
      const data = await uploadSharedFileRequest(room.id, file, setSharedProgress);
      onFileUploaded?.(data.file, data.message);
      showNotice(`Shared "${data.file.originalName}"`);
    } catch (err) {
      setPanelError(err.normalized?.message || 'File upload failed.');
    } finally {
      setUploadingShared(false);
      setSharedProgress(0);
      if (sharedInputRef.current) sharedInputRef.current.value = '';
    }
  };

  const handleResumeUpload = async (file) => {
    if (!file || !isCandidate || isCompleted) return;
    setPanelError('');
    setUploadingResume(true);
    setResumeProgress(0);
    try {
      const data = await uploadCandidateResumeRequest(room.id, file, setResumeProgress);
      onResumeUpdated?.(data.activeResume);
      showNotice('Active resume updated');
    } catch (err) {
      setPanelError(err.normalized?.message || 'Resume upload failed (PDF only, max 10 MB).');
    } finally {
      setUploadingResume(false);
      setResumeProgress(0);
      if (resumeInputRef.current) resumeInputRef.current.value = '';
    }
  };

  const handleDownload = async (fileItem) => {
    setPanelError('');
    try {
      await downloadAuthorizedFile(room.id, fileItem.id, fileItem.originalName);
    } catch (err) {
      setPanelError(err.normalized?.message || 'Download failed.');
    }
  };

  const handleDelete = async (fileItem) => {
    setPanelError('');
    try {
      const data = await deleteRoomFileRequest(room.id, fileItem.id);
      onFileDeleted?.(data.deletedFileId, data.purpose);
      showNotice(`Removed "${fileItem.originalName}"`);
    } catch (err) {
      setPanelError(err.normalized?.message || 'Failed to delete file.');
    }
  };

  const handleParseResume = async () => {
    if (!activeResume || isCompleted) return;
    setPanelError('');
    setParsingResume(true);
    try {
      const data = await parseResumeRequest(room.id);
      if (data?.stale) {
        showNotice('Resume changed while parsing; please parse the new version.');
        return;
      }
      if (data?.activeResume) {
        onResumeUpdated?.(data.activeResume);
        const status = data.activeResume.resumeParsing?.status;
        if (status === 'completed') {
          showNotice('Resume text extracted successfully');
        }
      }
    } catch (err) {
      setPanelError(
        err.normalized?.message ||
          'Unable to parse resume right now. Your interview can continue normally.'
      );
    } finally {
      setParsingResume(false);
    }
  };

  const handleTogglePreview = async () => {
    if (previewOpen) {
      setPreviewOpen(false);
      return;
    }

    setPanelError('');
    setPreviewLoading(true);
    try {
      const data = await getExtractedResumeRequest(room.id);
      setPreviewData(data);
      setPreviewOpen(true);
    } catch (err) {
      setPanelError(err.normalized?.message || 'Unable to load extracted resume text.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSavePreparation = async (event) => {
    event.preventDefault();
    if (isCompleted) return;
    setPanelError('');
    setSavingPrep(true);

    try {
      const payload = isCandidate
        ? {
            candidateExperienceLevel: expLevel,
            candidateSkills: skillsText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
              .slice(0, 30),
            candidateSummary: summary.trim(),
          }
        : {
            jobDescription: jobDescription.trim(),
          };

      const data = await updatePreparationRequest(room.id, payload);
      onPreparationUpdated?.(data.preparation);
      showNotice('Interview preparation saved');
    } catch (err) {
      setPanelError(
        err.normalized?.details?.[0]?.message ||
          err.normalized?.message ||
          'Failed to save preparation details.'
      );
    } finally {
      setSavingPrep(false);
    }
  };

  const handleDrop = (event, target) => {
    event.preventDefault();
    setDragActive(false);
    const [dropped] = Array.from(event.dataTransfer?.files || []);
    if (!dropped) return;
    if (target === 'resume') handleResumeUpload(dropped);
    else handleSharedUpload(dropped);
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
        <div className="flex items-center gap-1.5 rounded-lg bg-slate-950/70 p-1">
          {[
            { id: 'resume', label: 'Resume' },
            { id: 'prep', label: 'Prep Context' },
            { id: 'files', label: `Shared Files (${files.length})` },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                setPanelError('');
              }}
              className={`cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium transition ${
                tab === item.id
                  ? 'bg-sky-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <span className="text-[11px] text-slate-500">
          Stored privately · AI parsing starts in Module 7
        </span>
      </div>

      {panelError ? (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200"
        >
          {panelError}
        </div>
      ) : null}

      {panelNotice ? (
        <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-200">
          {panelNotice}
        </div>
      ) : null}

      {/* RESUME TAB */}
      {tab === 'resume' ? (
        <div className="mt-4 space-y-4">
          {activeResume ? (
            <div className="space-y-3 rounded-xl border border-slate-700/80 bg-slate-950/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs font-semibold uppercase tracking-[0.14em] text-emerald-400">
                      Active Resume (PDF)
                    </p>
                    {(() => {
                      const st = activeResume.resumeParsing?.status || 'pending';
                      return (
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                            PARSE_STATUS_STYLES[st] || PARSE_STATUS_STYLES.pending
                          }`}
                        >
                          {PARSE_STATUS_LABELS[st] || st}
                        </span>
                      );
                    })()}
                  </div>
                  <p className="mt-1 truncate text-sm font-medium text-white">
                    {activeResume.originalName}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {formatBytes(activeResume.sizeBytes)} · Uploaded by{' '}
                    {activeResume.uploaderName} · {formatTime(activeResume.uploadedAt)}
                    {activeResume.resumeParsing?.pageCount > 0
                      ? ` · ${activeResume.resumeParsing.pageCount} page${
                          activeResume.resumeParsing.pageCount === 1 ? '' : 's'
                        }`
                      : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!isCompleted ? (
                    <button
                      type="button"
                      onClick={handleParseResume}
                      disabled={
                        parsingResume || activeResume.resumeParsing?.status === 'processing'
                      }
                      className="cursor-pointer rounded-lg border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {parsingResume || activeResume.resumeParsing?.status === 'processing'
                        ? 'Parsing...'
                        : activeResume.resumeParsing?.status === 'completed'
                          ? 'Re-parse text'
                          : activeResume.resumeParsing?.status === 'failed'
                            ? 'Retry parse'
                            : 'Parse resume'}
                    </button>
                  ) : null}

                  {activeResume.resumeParsing?.status === 'completed' ? (
                    <button
                      type="button"
                      onClick={handleTogglePreview}
                      disabled={previewLoading}
                      className="cursor-pointer rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                    >
                      {previewLoading
                        ? 'Loading...'
                        : previewOpen
                          ? 'Hide text'
                          : 'Preview text'}
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => handleDownload(activeResume)}
                    className="cursor-pointer rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
                  >
                    Download PDF
                  </button>
                  {!isCompleted && (isCandidate || isInterviewer) ? (
                    <button
                      type="button"
                      onClick={() => handleDelete(activeResume)}
                      className="cursor-pointer rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-rose-300 transition hover:border-rose-500/50 hover:bg-rose-500/10"
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
              </div>

              {/* Extraction error / scanned PDF guidance */}
              {activeResume.resumeParsing?.status === 'failed' &&
              activeResume.resumeParsing?.errorMessage ? (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-rose-200"
                >
                  <strong className="font-semibold">
                    {activeResume.resumeParsing.errorCode === 'SCANNED_PDF'
                      ? 'Scanned PDF detected: '
                      : activeResume.resumeParsing.errorCode === 'ENCRYPTED_PDF'
                        ? 'Protected PDF: '
                        : 'Extraction failed: '}
                  </strong>
                  {activeResume.resumeParsing.errorMessage}
                </div>
              ) : null}

              {/* Extraction warnings (truncation, page cap, etc.) */}
              {activeResume.resumeParsing?.warnings?.length > 0 ? (
                <ul className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
                  {activeResume.resumeParsing.warnings.map((warning, idx) => (
                    <li key={idx}>• {warning}</li>
                  ))}
                </ul>
              ) : null}

              {/* Safe plain-text preview (untrusted content — never rendered as HTML) */}
              {previewOpen && previewData ? (
                <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
                    <span>
                      Extracted Text Preview (untrusted document data) · {previewData.charCount}{' '}
                      chars · {previewData.pageCount} page
                      {previewData.pageCount === 1 ? '' : 's'}
                    </span>
                    {previewData.truncated ? (
                      <span className="text-amber-300">Truncated</span>
                    ) : null}
                  </div>
                  <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-200">
                    {previewData.extractedText || 'No extracted text available.'}
                  </pre>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 p-5 text-center text-xs text-slate-400">
              {isCandidate
                ? 'No active resume uploaded yet. Upload a PDF below.'
                : 'The candidate has not uploaded a resume yet.'}
            </div>
          )}

          {isCandidate && !isCompleted ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => handleDrop(e, 'resume')}
              className={`rounded-xl border-2 border-dashed p-5 text-center transition ${
                dragActive
                  ? 'border-sky-400 bg-sky-500/10'
                  : 'border-slate-700 bg-slate-950/40 hover:border-slate-600'
              }`}
            >
              <input
                ref={resumeInputRef}
                type="file"
                accept=".pdf,application/pdf"
                className="hidden"
                onChange={(e) => handleResumeUpload(e.target.files?.[0])}
              />
              <p className="text-sm font-medium text-slate-200">
                {activeResume ? 'Replace active resume (PDF only)' : 'Upload your resume (PDF only)'}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Drag and drop a PDF here, or choose a file (max 10 MB).
              </p>
              <button
                type="button"
                onClick={() => resumeInputRef.current?.click()}
                disabled={uploadingResume}
                className="mt-3 cursor-pointer rounded-lg border border-sky-400/40 bg-sky-500/15 px-3.5 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-60"
              >
                {uploadingResume ? `Uploading ${resumeProgress}%...` : 'Select PDF'}
              </button>
              {uploadingResume ? (
                <div className="mx-auto mt-3 h-1.5 max-w-xs overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full bg-sky-400 transition-all"
                    style={{ width: `${resumeProgress}%` }}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* PREPARATION CONTEXT TAB */}
      {tab === 'prep' ? (
        <form onSubmit={handleSavePreparation} className="mt-4 space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            {/* Candidate section */}
            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-emerald-400">
                Candidate Profile Context
              </p>
              {isCandidate && !isCompleted ? (
                <>
                  <div>
                    <label htmlFor="prep-exp" className="block text-xs text-slate-300">
                      Experience Level
                    </label>
                    <select
                      id="prep-exp"
                      value={expLevel}
                      onChange={(e) => setExpLevel(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-sky-400"
                    >
                      {EXPERIENCE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="prep-skills" className="block text-xs text-slate-300">
                      Key Skills (comma-separated)
                    </label>
                    <input
                      id="prep-skills"
                      type="text"
                      value={skillsText}
                      onChange={(e) => setSkillsText(e.target.value)}
                      placeholder="React, Node.js, MongoDB, System Design"
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
                    />
                  </div>
                  <div>
                    <label htmlFor="prep-summary" className="block text-xs text-slate-300">
                      Short Professional Experience
                    </label>
                    <textarea
                      id="prep-summary"
                      rows={3}
                      maxLength={1500}
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      placeholder="Briefly summarize your recent roles, projects, and strengths..."
                      className="mt-1 w-full resize-none rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingPrep}
                    className="cursor-pointer rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                  >
                    {savingPrep ? 'Saving...' : 'Save candidate profile'}
                  </button>
                </>
              ) : (
                <div className="space-y-2 text-xs text-slate-300">
                  <p>
                    <span className="text-slate-500">Experience:</span>{' '}
                    <span className="capitalize">
                      {room.preparation?.candidateExperienceLevel || 'Not provided'}
                    </span>
                  </p>
                  <p>
                    <span className="text-slate-500">Skills:</span>{' '}
                    {room.preparation?.candidateSkills?.length > 0
                      ? room.preparation.candidateSkills.join(', ')
                      : 'Not provided'}
                  </p>
                  <p className="whitespace-pre-wrap text-slate-400">
                    {room.preparation?.candidateSummary || 'No summary added yet.'}
                  </p>
                </div>
              )}
            </div>

            {/* Interviewer JD section */}
            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-sky-400">
                Job Description (Optional)
              </p>
              {isInterviewer && !isCompleted ? (
                <>
                  <textarea
                    rows={7}
                    maxLength={5000}
                    value={jobDescription}
                    onChange={(e) => setJobDescription(e.target.value)}
                    placeholder="Paste key responsibilities and requirements to tailor future AI questions (Module 7)..."
                    className="w-full resize-none rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
                  />
                  <button
                    type="submit"
                    disabled={savingPrep}
                    className="cursor-pointer rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
                  >
                    {savingPrep ? 'Saving...' : 'Save job description'}
                  </button>
                </>
              ) : (
                <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-400">
                  {room.preparation?.jobDescription || 'No job description added yet.'}
                </p>
              )}
            </div>
          </div>
        </form>
      ) : null}

      {/* SHARED FILES TAB */}
      {tab === 'files' ? (
        <div className="mt-4 space-y-4">
          {!isCompleted ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => handleDrop(e, 'shared')}
              className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed px-4 py-3 transition ${
                dragActive
                  ? 'border-sky-400 bg-sky-500/10'
                  : 'border-slate-700 bg-slate-950/40'
              }`}
            >
              <input
                ref={sharedInputRef}
                type="file"
                accept={SHARED_ACCEPT}
                className="hidden"
                onChange={(e) => handleSharedUpload(e.target.files?.[0])}
              />
              <div className="text-xs text-slate-400">
                Share <strong className="text-slate-200">PDF, DOCX, TXT, PNG, JPEG</strong> (max 10 MB) — drag &amp; drop here.
              </div>
              <button
                type="button"
                onClick={() => sharedInputRef.current?.click()}
                disabled={uploadingShared}
                className="cursor-pointer rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
              >
                {uploadingShared ? `Uploading ${sharedProgress}%...` : 'Upload file'}
              </button>
            </div>
          ) : null}

          {uploadingShared ? (
            <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full bg-sky-400 transition-all"
                style={{ width: `${sharedProgress}%` }}
              />
            </div>
          ) : null}

          {files.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-500">
              No shared files yet.
            </p>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {files.map((item) => {
                const canDelete =
                  !isCompleted && (item.uploadedBy === user?.id || isInterviewer);
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-white">
                        {item.originalName}
                      </p>
                      <p className="text-xs text-slate-400">
                        {formatBytes(item.sizeBytes)} · {item.uploaderName} ({item.uploaderRole}) ·{' '}
                        {formatTime(item.uploadedAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleDownload(item)}
                        className="cursor-pointer rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-sky-300 transition hover:border-sky-400/60 hover:text-sky-200"
                      >
                        Download
                      </button>
                      {canDelete ? (
                        <button
                          type="button"
                          onClick={() => handleDelete(item)}
                          className="cursor-pointer rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-rose-300 transition hover:border-rose-500/50 hover:bg-rose-500/10"
                        >
                          Delete
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

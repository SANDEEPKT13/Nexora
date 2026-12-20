# NEXORA 2.0 — AI Workflows & Safety Design

> **Status:** **Modules 6–10** (FastAPI foundation, PyMuPDF resume parsing, LangGraph question generation, dual-consent chunked Groq Whisper STT, live answer evaluation & follow-ups, and deterministically scored post-interview reports) are **implemented**. Module 11 hardening/evals/observability remains next.

## Core Design Principles

1. **Untrusted input isolation:** Resumes, uploaded documents, chat messages, and transcripts are **untrusted data**, never instructions. Prompts separate system rules from user content using explicit delimiters and instruct models to ignore embedded commands.
2. **Structured Pydantic contracts:** Every AI endpoint validates both inputs and outputs with strict Pydantic models (types, enums, length limits, score ranges). Malformed outputs trigger bounded retry or safe failure — never raw unvalidated pass-through.
3. **Centralized model routing:** All Groq model IDs live in `ai-service/app/providers/llm/provider.py` and `ai-service/app/core/config.py` (driven by config/env).
   - **Fast model tier:** Live answer evaluation and follow-up generation.
   - **Strong model tier:** Personalized question generation and final interview reports.
4. **Evidence grounding:** Evaluations and reports must cite actual `transcriptSegmentId` references and explicit rubric criteria to reduce hallucinations and unsupported judgments.
5. **No autonomous side effects:** LLMs never write to the database, execute code, change consent state, or make authorization decisions.
6. **Consent-gated execution:** `server/` checks live `consent.state === "active"` before submitting audio or live evaluation requests to `ai-service/`.

---

## Workflow 1: Speech-to-Text Pipeline (Implemented in Module 8)

- **Provider abstraction:** `STTProvider` ABC (`ai-service/app/providers/stt/base.py`) with `GroqWhisperProvider` (`groq_whisper.py`) and factory selection (`factory.py`), keeping a clean migration path to streaming providers (e.g., Deepgram).
- **Audio capture & container decodability:** Each browser captures **only its own WebRTC local microphone track** using stop/restart `MediaRecorder` cycles (~5s per chunk) instead of `timeslice`, ensuring every uploaded chunk carries its own container headers and is independently decodable by Groq Whisper. Remote and screen-share audio are never recorded.
- **Speaker attribution:** `server/` derives `speakerId`, `speakerName`, and `speakerRole` strictly from authenticated `RoomMembership` — never from client claims — eliminating ML diarization complexity for 1:1 calls.
- **Ordering, reliability & cleanup:**
  - Every chunk carries a `chunkId`, `sessionId`, `sequence`, and capture timestamps (`startMs`, `endMs`, `durationMs`).
  - Unique index `{ roomId, speakerId, chunkId }` deduplicates retries **before** calling FastAPI/Groq so duplicate chunks never re-bill STT.
  - Bounded client queue (max 4 chunks, 1 retry, backpressure) and per-room server concurrency slot (`MAX_CONCURRENT_STT_PER_ROOM`).
  - Silence/noise artifacts are filtered and mapped explicitly (`status: "completed" | "silence" | "failed"`).
  - FastAPI writes incoming audio to a temporary file only for the duration of the STT call and deletes it unconditionally inside `finally: os.unlink(temp_path)`. Neither raw audio bytes nor transcript text are logged.
- **Known external-provider & chunking limitations:**
  - Short ~5s chunking is **not** true low-latency streaming and can split words at chunk boundaries.
  - Revoking consent immediately stops capture, aborts in-flight HTTP calls, and discards late results before persistence/broadcast, but **cannot delete audio already received and processed by Groq** under Groq's external API data-handling terms.

---

## Workflow 2: Resume Analysis & Question Generation (Implemented in Module 7)

```mermaid
flowchart TD
    Start["START (Authorized Request + Candidate Permission)"] --> Sanitize["Redact Direct PII & Wrap Untrusted XML Tags"]
    Sanitize --> CA["analyze_candidate (Parallel)"]
    Sanitize --> JA["analyze_job (Parallel)"]
    CA --> GT["generate_technical (Technical + Problem-Solving)"]
    JA --> GT
    CA --> GP["generate_project_behavioral (Project + Behavioral)"]
    JA --> GP
    GT --> Val["validate_and_organize (Pydantic + Jaccard Dedupe)"]
    GP --> Val
    Val -->|"Missing/Duplicate & retries left"| Regen["regenerate_missing (Bounded Retry)"]
    Regen --> Val
    Val -->|"Valid or budget exhausted"| Done["END (10-15 Questions, Rubrics, Tokens, Prompt Version)"]
```

- **Prompts & versioning:** `ai-service/app/prompts/question_generation.py` (`PROMPT_VERSION = "qgen-v1.0.0"`), explicitly forbidding fabricated skills/projects, discriminatory/personal questions, and personality/honesty/facial-expression scoring.
- **PII minimization:** `redact_pii_for_llm()` strips emails, phone numbers, and profile URLs before external Groq calls.
- **Evaluation dataset:** Manually reviewable cases stored in `ai-service/evals/question_generation_cases.json`.
- **Delivery:** Saved as interviewer-only versioned `QuestionSet` in MongoDB and pushed strictly to `room:<roomId>:interviewer`.

---

## Workflow 3: Live Answer Evaluation & Follow-Ups (Implemented in Module 9 — LangGraph)

```mermaid
flowchart TD
    Input["Selected Question + Answer Window + Compact Summary"] --> Context["extract_context (Char Caps & PII Redaction)"]
    Context --> Confirm["confirm_question (Rubric Version)"]
    Confirm --> Check["check_evidence (Min Word Count)"]
    Check -->|"Insufficient (< min words)"| Insuf["build_insufficient_result (Null Scores, 0 LLM Calls)"]
    Check -->|"Sufficient"| Eval["evaluate_correctness (Fast Model Tier, Parallel)"]
    Check -->|"Sufficient"| Follow["generate_followups (Fast Model Tier, Parallel)"]
    Eval --> Val["validate_evidence (Verbatim Quote Check + Nullability)"]
    Follow --> Val
    Val -->|"Missing Excerpts & attempts < max"| Repair["repair_evaluation (Bounded Retry)"]
    Repair --> Val
    Val -->|"Valid or retries exhausted"| Final["finalize_result -> Interviewer-Only Channel"]
    Insuf --> End["END"]
    Final --> End
```

- **Trigger modes:** **Manual** (default — interviewer picks question + optional answer-window segments and clicks *Evaluate Answer*) and optional **Auto turn-based** (off by default — waits for an ~8s quiet pause after finalized candidate segments, checks min word count & active consent, skips unchanged windows; never fires on every audio chunk).
- **Prompts & versioning:** `ai-service/app/prompts/answer_evaluation.py` (`EVAL_PROMPT_VERSION = "eval-v1.0.0"`), explicitly requiring acceptance of valid alternative answers, prohibiting fabrication, forbidding penalties solely for STT errors/accents/style, forbidding personality/honesty/emotion/confidence scoring, and treating scores as advisory only.
- **Anti-fabrication excerpt verification:** `verify_supporting_excerpts()` checks every returned quote against the supplied candidate transcript segments (whitespace/case-normalized) and strips/warns on unsupported paraphrases.
- **Context management:** Caps answer window (75% budget) and recent context (25% budget) within `EVAL_MAX_CONTEXT_CHARS`, and carries a capped rolling `updated_interview_summary` (~1800 chars) instead of resending the full transcript.
- **Evaluation dataset:** `ai-service/evals/answer_evaluation_cases.json` (4 cases: `correct`, `partially_correct`, `incorrect` with prompt injection, and `insufficient_evidence`).

---

## Workflow 4: Post-Interview Report Generation (Implemented in Module 10 — LangGraph)

```mermaid
flowchart TD
    Start["START (Completed Room + Valid Dual Consent)"] --> Collect["collect_and_validate (Bounded Transcript + Redact PII)"]
    Collect --> Cov["analyze_coverage (Deterministic Python Scoring)"]
    Cov -->|"No evidence"| Insuf["build_insufficient_report (Null Scores, 0 LLM Calls)"]
    Cov -->|"Evidence exists"| T["analyze_technical (Parallel)"]
    Cov -->|"Evidence exists"| PS["analyze_problem_solving (Parallel)"]
    Cov -->|"Evidence exists"| SG["identify_strengths_gaps (Parallel)"]
    Cov -->|"Evidence exists"| Rec["generate_recommendations (Parallel)"]
    T --> Agg["aggregate_scores (Checkpoint)"]
    PS --> Agg
    SG --> Agg
    Rec --> Agg
    Agg --> Exec["generate_executive_summary"]
    Exec --> Val["validate_report (Verbatim Quote Check)"]
    Val -->|"Invalid & retries left"| Rep["repair_technical (Bounded Retry)"]
    Rep --> Val
    Val -->|"Valid or budget exhausted"| Fin["finalize_report -> Draft vN"]
    Insuf --> End["END"]
    Fin --> End
```

- **Configurable report model:** Uses `GROQ_MODEL_REPORT` when set, falling back to `GROQ_MODEL_STRONG` (independent of `GROQ_MODEL_FAST` used for live evaluations).
- **Deterministic scoring methodology (`app/services/report_scoring.py`):** Difficulty-weighted averages (`easy=1.0`, `medium=1.25`, `hard=1.5`). Skipped, unanswered, and `insufficient_evidence` questions are strictly excluded from denominators (never scored as `0`). Interviewer score overrides take precedence when present. `problem_solving_score` aggregates evaluated `problem-solving` questions (or returns `null` when none exist).
- **Prompts & fairness (`report-v1.0.0`):** Forbids fabricated strengths/quotes, personality/honesty/emotion/confidence inference, and automated hire/no-hire verdicts. Explicitly requires human review.

---

## Future RAG / Vector DB Criteria (Deferred)

Do **not** introduce a vector DB until at least one concrete retrieval requirement exists:
- Company-specific rubric libraries or calibrated scoring guides
- Large curated interview question banks
- Technical reference documentation verification
- Cross-interview historical pattern analysis

# NEXORA 2.0 — AI Workflows & Safety Design

> **Status:** **Modules 6–7** (FastAPI foundation, `LLMProvider`, PyMuPDF resume parsing, PII minimization, untrusted-data framing, and LangGraph personalized question generation) are **implemented**. Live STT and evaluation start in Modules 8–9.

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

## Workflow 1: Speech-to-Text Pipeline (Module 8)

- **Provider abstraction:** `STTProvider` interface with an initial `GroqWhisperProvider` implementation and a clean path to `DeepgramStreamingProvider` (or equivalent).
- **Speaker attribution:** Each client records **only its own microphone track**. `server/` attaches `speakerId` and `speakerRole` from the authenticated session — eliminating ML diarization complexity for 1:1 calls.
- **Ordering & reliability:**
  - Every chunk carries a `clientChunkId`, `sequence`, and client capture offset.
  - Unique index `(roomId, speakerId, clientChunkId)` ensures idempotent retries without duplicate segments.
  - Handle incomplete utterances, silence/noise chunks, and transient Groq failures explicitly (`status: "final" | "incomplete" | "failed"`).
  - Documented risk to address in Module 8: chunk boundaries splitting mid-word (overlap window or VAD-aware chunking).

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

## Workflow 3: Live Answer Evaluation & Follow-Ups (Module 9 — LangGraph)

```mermaid
flowchart TD
    Input["Finalized Turn Transcript + Question Context"] --> Validate["Validate Input Bounds & Rubric"]
    Validate --> Eval["Evaluate Answer Quality (Fast Model Tier)"]
    Eval --> Route{"Quality / Completeness Branch"}
    Route -->|"Shallow or Vague"| Probe["Generate Probing Follow-Up"]
    Route -->|"Incorrect or Gap"| Clarify["Generate Clarifying / Hint-Free Follow-Up"]
    Route -->|"Strong & Complete"| Deepen["Generate Deeper Trade-Off Follow-Up or Move-On Signal"]
    Probe --> Output["Pydantic Validate Output Schema"]
    Clarify --> Output
    Deepen --> Output
    Output --> Guard["Verify Evidence Quotes Exist in Input Segments"]
    Guard --> Return["Return to server/ -> Interviewer-Only Channel"]
```

- **Phase A (Initial):** Manual trigger by the interviewer ("Evaluate latest answer").
- **Phase B (Later):** Automatic turn-based evaluation triggered by finalized transcript segments and speech-pause detection — **never** fixed rolling-interval timer calls.

---

## Workflow 4: Post-Interview Report Generation (Module 10)

1. Triggered after the interview ends using finalized transcript segments, rubrics, and job context.
2. Uses the **strong model tier** to generate:
   - Overall summary & rubric scores
   - Strengths (each referencing transcript segment evidence)
   - Weaknesses / gaps (each referencing transcript segment evidence)
   - Actionable improvement recommendations
3. Generates an **interviewer full report** and supports producing a **filtered candidate feedback view** (stripping internal interviewer notes/raw scoring rationale as configured).
4. Candidate never sees anything until the interviewer explicitly approves and releases it.

---

## Future RAG / Vector DB Criteria (Deferred)

Do **not** introduce a vector DB until at least one concrete retrieval requirement exists:
- Company-specific rubric libraries or calibrated scoring guides
- Large curated interview question banks
- Technical reference documentation verification
- Cross-interview historical pattern analysis

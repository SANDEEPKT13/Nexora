# ADR-001: Initial Architecture and Engineering Decisions

- **Status:** Accepted
- **Date:** 2026-12-19
- **Context:** Establishing foundational architectural boundaries for NEXORA 2.0 before creating code or installing dependencies.

## Decisions

### 1. Per-Room Roles Instead of Fixed Account Roles
- **Decision:** Model `interviewer` and `candidate` on a room membership record rather than globally on the `User` document.
- **Rationale:** Real users frequently switch roles across interviews (e.g., an engineer interviewing candidates and also applying elsewhere).
- **Alternative Rejected:** Fixed `user.role` — simpler initially, but forces duplicate accounts or awkward role-switching hacks later.

### 2. JWT Access Tokens + Rotating HTTP-Only Refresh Cookies
- **Decision:** Short-lived JWT access tokens with HTTP-only, secure refresh cookies, refresh-token rotation, and server-side revocation.
- **Rationale:** Limits blast radius of leaked access tokens, protects refresh tokens from XSS via `HttpOnly`, and allows explicit logout/compromise revocation.
- **Alternative Rejected:** Long-lived JWT in `localStorage` (unrevocable and XSS-exposed); pure server sessions (less explicit practice with modern token rotation patterns).

### 3. Node.js Gateway Over Internal-Only FastAPI Service
- **Decision:** Browser traffic terminates solely at `server/` (Node.js). `ai-service/` (FastAPI) accepts only authenticated internal HTTP requests from `server/`.
- **Rationale:** Single source of truth for auth, RBAC, consent state, and rate limiting. Prevents direct browser bypass of interviewer-only endpoints or consent gates.
- **Alternative Rejected:** Direct browser-to-FastAPI calls — duplicates JWT/room-role authorization across two runtimes and widens CORS/attack surface.

### 4. Server-Side STT with Provider Abstraction (Groq Whisper Chunked First)
- **Decision:** Capture participant audio separately, send chunks via `server/` to `ai-service/`, transcribe via Groq Whisper behind an STT provider interface.
- **Rationale:** Reliable across browsers, preserves authenticated speaker identity without ML diarization, and supports upgrading to streaming STT (e.g., Deepgram) without rewriting interview logic.
- **Alternative Rejected:** Browser Web Speech API — inconsistent support, weaker accuracy, and weak server-side ordering/auditability.

### 5. Async Direct HTTP with Job-ID Design Before Queues
- **Decision:** Start with direct asynchronous HTTP calls between `server/` and `ai-service/`, while modeling long-running tasks (resume analysis, report generation) around job IDs, statuses, and explicit failure states.
- **Rationale:** Avoids running Redis/BullMQ before the core product works, while keeping the API contract queue-ready.
- **Alternative Rejected:** Premature BullMQ/Celery cluster — adds operational overhead before real bottlenecks exist.

### 6. MongoDB Now, Storage Abstraction, No Premature Vector DB
- **Decision:** Use MongoDB + Mongoose from the start; abstract local file storage for future S3-compatible migration; omit a vector DB until a justified RAG use case exists.
- **Rationale:** Single-interview context (resume + JD + transcript) fits structured storage and model context windows cleanly.
- **Alternative Rejected:** Adding a vector DB upfront — unnecessary complexity without a cross-document retrieval problem (e.g., rubrics, question banks, or historical analytics).

### 7. Dual Explicit Consent with Non-Destructive P2P Fallback
- **Decision:** Both participants must explicitly consent before STT/AI starts. Mid-interview revocation immediately stops AI audio capture, transcription, and further evaluation while letting the normal WebRTC call continue.
- **Rationale:** Respects participant privacy and avoids disrupting live human interviews.
- **Alternative Rejected:** Blocking the entire call on revocation or allowing unilateral interviewer recording.

### 8. Manual-First, Then Turn-Based AI Evaluation (No Rolling Intervals)
- **Decision:** Start with manual interviewer-triggered evaluation; later add turn-based triggers from finalized transcript segments and speech-pause detection. Use LangGraph conditional workflows, Pydantic schemas, and centralized Groq model routing.
- **Rationale:** Cuts token cost, noisy partial evaluations, and race conditions while yielding clearer, more actionable follow-ups.
- **Alternative Rejected:** Fixed timer-based polling (e.g., every 10s) — wastes LLM calls on mid-sentence noise and silences.

### 9. Monorepo With Three Independently Runnable Services
- **Decision:** Keep `client/` (React + JavaScript + Tailwind CSS), `server/` (Node.js + Express + MongoDB/Mongoose + Socket.io), `ai-service/` (Python + FastAPI + LangChain + LangGraph + Pydantic), and `docs/` in one repository.
- **Rationale:** Simplifies coordinating cross-service contracts, ADRs, and learning in one place without coupling runtime dependencies.

## Consequences

- Cross-service contracts (Node ↔ FastAPI) and environment boundaries must be explicitly documented and validated from Module 1.
- Audio chunking latency and duplicate/out-of-order transcript segments must be carefully handled in Module 8.
- The storage and STT abstractions must stay thin (just enough interface to swap implementations later).

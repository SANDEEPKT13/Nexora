# NEXORA 2.0 — Requirements

This document clearly separates **confirmed requirements** from **future / deferred proposals**.

---

## 1. Confirmed Functional Requirements

### Authentication & Authorization
- Per-room roles (`interviewer` or `candidate`) instead of fixed global account roles.
- JWT authentication with short-lived access tokens and HTTP-only refresh cookies.
- Refresh-token rotation, revocation, and secure cookie configuration.
- Backend-enforced room membership and role checks for **all** REST endpoints and Socket.io events.

### Interview Rooms & Real-Time Collaboration
- Private 1:1 interview rooms with controlled participant access.
- Socket.io signaling and real-time room chat.
- WebRTC audio/video communication with connection/reconnect handling and STUN/TURN configuration.
- Secure file sharing and resume uploads (local storage behind an S3-ready abstraction).

### Pre-Interview AI
- Generate 10–15 personalized interview questions based on candidate resume, experience, and job role.
- Generated questions are **interviewer-only** and enforced server-side.

### Consent Management & Live Transcription
- **Dual explicit consent** required before STT capture, transcription, or AI assessment begins.
- Revoking consent by either participant **immediately stops** AI audio capture, transcription, and further evaluation, while the normal P2P interview continues undisturbed.
- Existing transcript segments follow a clearly disclosed retention and deletion policy.
- Server-side STT (Groq Whisper chunked initially) behind a provider abstraction (migration path to Deepgram or another streaming provider).
- Separate per-participant audio capture with speaker identity attributed from authenticated room membership.
- Preserve timestamps, speaker identity, and ordering; handle incomplete utterances, duplicate segments, and transcription failures.

### Live AI Assistance (Interviewer-Only)
- Start with **manual** answer evaluation triggered by the interviewer.
- Later add automatic **turn-based** evaluation from finalized transcript segments and speech-pause detection (no fixed rolling-interval LLM calls).
- Conditional LangGraph workflows generate follow-up questions based on answer quality and interview context.
- Strictly interviewer-only visibility enforced by backend REST middleware and separate Socket.io authorization scopes.

### Post-Interview Reports & Data Control
- Structured performance report with strengths, weaknesses, and improvement recommendations.
- Feedback must be grounded in actual transcript evidence and evaluation rubrics.
- Interviewer reviews and releases a **filtered** feedback report to the candidate after the interview.
- Transcript export and explicit data deletion controls.

---

## 2. Confirmed Non-Functional & Security Requirements

- **Gateway invariant:** Node.js (`server/`) is the sole browser-facing gateway; browsers must never call `ai-service` (FastAPI) directly.
- **Untrusted data boundary:** Resumes, uploaded files, chat messages, and transcripts are treated strictly as untrusted data, never instructions.
- **Structured AI outputs:** All AI outputs validated strictly with Pydantic schemas.
- **Centralized model routing:** Fast models for live evaluation/follow-ups; stronger models for question generation and final reports.
- **No hardcoded secrets:** Environment-driven configuration with fail-fast startup validation.
- **Job-ready async design:** Long-running AI operations modeled around job IDs, statuses, and explicit failure handling.
- **File upload safety:** Allowlisted MIME types + magic-byte validation, size limits, random storage keys, storage outside public static paths, authorized download endpoints.
- **Rate limiting & payload bounds:** Protect auth, uploads, chat, signaling, and AI endpoints against abuse.
- **Privacy in logs:** Do not log secrets, full resumes, or raw full transcripts in production.

---

## 3. Future / Deferred Proposals (Not Committed Yet)

- Automatic turn-based pause/VAD evaluation trigger (deferred until after manual trigger works).
- Streaming STT migration (e.g., Deepgram WebSocket) behind the STT provider interface.
- S3-compatible object storage migration (before production deployment).
- Redis and BullMQ background worker queue (when reliability/load justifies it).
- Docker containerization and CI/CD pipeline (incremental introduction).
- Vector database / RAG (only if justified by technical reference retrieval, question banks, company rubrics, or historical interview analysis).
- Multi-device session management UI, OAuth/SSO, email verification, and multi-language interviews.
- Automated LLM evaluation suite (golden datasets and regression checks in Module 11).

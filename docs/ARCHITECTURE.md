# NEXORA 2.0 — System Architecture

This document describes the target architecture for NEXORA 2.0 and explicitly separates **confirmed decisions** from **future / deferred proposals**.

## High-Level Topology

```mermaid
flowchart LR
    Browser["Browser Client (React + JS + Tailwind)"]
    Server["App Gateway (Node.js + Express + Socket.io)"]
    AI["AI Service (Python + FastAPI + LangGraph)"]
    Mongo["MongoDB (Mongoose)"]
    Storage["File Storage (Local Abstraction -> S3)"]
    Groq["Groq API (LLM + Whisper STT)"]
    Turn["STUN / TURN Servers"]

    Browser -->|"HTTPS REST + WSS Socket.io"| Server
    Browser <-->|"WebRTC Audio/Video (P2P / Relay)"| Turn
    Server <-->|"Mongoose"| Mongo
    Server <-->|"Storage Interface"| Storage
    Server -->|"Authenticated Internal HTTP"| AI
    AI -->|"Groq API (Model Routing)"| Groq
```

## Service Responsibilities

### `client/` (React, JavaScript, Tailwind CSS)
- Renders candidate and interviewer experiences based on server-provided room role.
- Manages local media devices, WebRTC `RTCPeerConnection`, and Socket.io client state.
- Captures participant audio separately when dual consent is active (Module 8+).
- Never communicates directly with `ai-service` and never holds secrets or AI API keys.

### `server/` (Node.js, Express.js, MongoDB, Mongoose, Socket.io)
- Primary application gateway, authentication authority, and authorization boundary.
- Manages users, per-room memberships/roles, refresh tokens (rotation + revocation), private rooms, signaling, chat, consent state, and file uploads behind a storage interface.
- Enforces separate Socket.io authorization scopes (e.g., shared room channel vs. interviewer-only channel).
- Proxies AI operations to `ai-service` over authenticated internal HTTP and persists job statuses, transcripts, questions, evaluations, and reports.

### `ai-service/` (Python, FastAPI, LangChain, LangGraph, Pydantic, Groq API)
- Internal-only service with no direct browser access.
- Validates all incoming requests and all LLM outputs with Pydantic schemas.
- Treats resumes, chat, and transcripts strictly as untrusted data.
- Centralizes model routing (fast models for live evaluation/follow-ups; stronger models for question generation and final reports).
- Abstracts STT providers behind a clean interface (starting with Groq Whisper chunked transcription).
- Runs LangGraph conditional workflows for answer evaluation and follow-up generation.

---

## Core Data Flows (Target Design)

### 1. Authentication & Per-Room Access
1. User authenticates via `server/` and receives a short-lived JWT access token plus an HTTP-only, secure refresh cookie (rotated on each refresh, revocable in MongoDB).
2. Every room REST request and Socket.io handshake/event verifies room membership and resolves the user's **role in that specific room** (`interviewer` or `candidate`).

### 2. Peer-to-Peer Interview Room & WebRTC Media (Modules 3–4)
1. Authorized participants join `room:<roomId>` on Socket.io. Only verified interviewers are additionally joined to `room:<roomId>:interviewer`.
2. Clients fetch ICE servers from authenticated `GET /api/rooms/:roomId/ice-servers`. When `TURN_SHARED_SECRET` is set (e.g., `coturn --use-auth-secret`), the server mints short-lived HMAC-SHA1 credentials so permanent TURN secrets never ship to the browser.
3. Signaling (`webrtc:ready`, `webrtc:offer`, `webrtc:answer`, `webrtc:ice-candidate`, `media:state`) flows through `server/` with Zod validation, rate limits, and strict room-membership checks — **SDP/ICE payloads are never logged**, and media flows directly peer-to-peer (or via TURN when strict NATs require relay).
4. Clients use the **Perfect Negotiation** pattern (`candidate` polite, `interviewer` impolite) to eliminate offer collisions, queue early ICE candidates until `remoteDescription` is set, swap camera ↔ screen share via `RTCRtpSender.replaceTrack()`, and trigger ICE restarts on stalled/failed connections.

### 3. Internal AI Gateway & Resume Parsing (Module 6)
1. Authorized room members trigger `POST /api/rooms/:roomId/resume/parse` on `server/`.
2. `server/` claims an atomic `processing` lock on the active `FileRecord`, reads raw PDF bytes via the storage abstraction, and transfers them as multipart FormData over internal HTTP (`X-Internal-Service-Token`, verified with `hmac.compare_digest()`). Arbitrary filesystem paths or URLs are never accepted.
3. `ai-service/` extracts normalized page-labeled text strictly in memory with PyMuPDF (handling corrupted, encrypted, empty, and scanned PDFs, page caps, and char caps) with **zero LLM calls** and **zero logging of resume text**.
4. `server/` persists the result conditionally on `{ _id, roomId, isActiveResume: true }` to discard stale results if the resume was replaced mid-parse, and broadcasts status metadata only (`file:resume-updated`) over Socket.io.

### 4. Permission-Gated Question Generation (Module 7)
1. Candidate explicitly grants or revokes `aiQuestionPermission` via `POST /api/rooms/:roomId/ai-permission`.
2. Only the verified **interviewer** can trigger `POST /api/rooms/:roomId/questions/generate` (requires `granted` permission and blocks concurrent duplicates).
3. `server/` calls FastAPI `POST /v1/questions/generate` where direct PII is redacted, untrusted resume/JD text is XML-delimited, and a LangGraph workflow runs parallel analysis + parallel generation + deduplication + bounded conditional retry.
4. Versioned `QuestionSet` records persist in MongoDB, automatically flip to `isStale: true` when resume or prep context changes (`prepVersion`), and broadcast strictly on `room:<roomId>:interviewer`.

### 5. Consent-Gated Audio Capture & Transcription (Implemented in Module 8)
1. **Separate explicit dual consent:** Room-specific `ConsentRecord` tracks `interviewer` and `candidate` decisions (`pending` | `granted` | `denied` | `revoked`) with policy version (`CONSENT_POLICY_VERSION`), timestamps, and append-only audit `events[]`. This is strictly separate from Module 7's `aiQuestionPermission` (resume analysis).
2. Only when **both** participants explicitly grant consent does `overallState` transition to `active` and mint a new UUID `activeSessionId`.
3. Each client captures **only its own WebRTC microphone track** via stop/restart `MediaRecorder` cycles (~5s independently decodable chunks), respects mute state, uses a bounded queue/backpressure with retry, and uploads to `POST /api/rooms/:roomId/transcript/chunks`.
4. `server/` enforces rate limiting, room membership, active room status, active dual consent + matching `activeSessionId`, chunk format/size/duration limits, deduplication (`{ roomId, speakerId, chunkId }`), and per-room concurrency caps (`MAX_CONCURRENT_STT_PER_ROOM`). Speaker identity and role are derived strictly from authenticated `RoomMembership`.
5. FastAPI (`POST /v1/stt/transcribe-chunk`) delegates to `STTProvider` (`GroqWhisperProvider`), deletes temporary audio files unconditionally in `finally:`, and never logs raw audio or transcript text.
6. **Mid-interview revocation & race guard:** If either participant revokes consent (or the interview ends), `server/` immediately clears `activeSessionId`, calls `abortRoomSessions(roomId)` (`AbortController` cancellation), and emits `consent:updated` so clients stop recording immediately. Any in-flight STT request also rechecks `verifyActiveConsentSession(roomId, sessionId)` **after** FastAPI returns and discards late results (0 DB writes, 0 broadcasts). The normal peer-to-peer WebRTC call continues undisturbed.
7. **External provider disclosure:** Revoking consent stops all further capture and discards late/in-flight results, and participants can delete stored transcripts via `DELETE /api/rooms/:roomId/transcript` (alongside TTL `expiresAt` retention). However, audio already transmitted to and processed by Groq cannot be retracted from the external provider.

### 6. Interviewer-Only Live Answer Evaluation (Implemented in Module 9)
1. Strictly gated to verified **interviewers** (`INTERVIEWER_ONLY` on REST and `room:<roomId>:interviewer` on Socket.io) AND active dual consent (`verifyActiveConsentSession`).
2. `server/` builds a bounded transcript window (manual selection or trailing contiguous candidate turn), checks `contextHash` to reuse cached results when unchanged, and enforces a per-room concurrency slot (`MAX_CONCURRENT_EVAL_PER_ROOM`, returning `409 EVALUATION_IN_PROGRESS` on overlap).
3. `server/` calls FastAPI `POST /v1/evaluations/answer` with an `AbortSignal` registered in `transcriptionControl.js`, so revoking consent or ending the interview immediately cancels **both** in-flight STT and in-flight evaluation calls.
4. FastAPI runs the controlled LangGraph workflow on the **fast model tier** (`groq_model_fast`), skips LLM scoring for insufficient evidence (`null` scores), verifies supporting excerpts verbatim against input segments, and logs metadata only.
5. `server/` rechecks live consent and matching `activeSessionId` **after** FastAPI returns, discarding late results (0 DB writes, 0 broadcasts). Interviewer overrides and notes are saved in `interviewerOverride`, keeping original AI evaluations immutable.

### 7. Post-Interview Report, Approval Gate & Filtered Release (Implemented in Module 10)
1. Only the **interviewer** can generate a report, and strictly **after** `room.status === 'completed'` and valid dual consent is verified (no pre-completion revocation).
2. `ai-service` (`POST /v1/reports/generate`) executes a parallel LangGraph synthesis workflow using `GROQ_MODEL_REPORT` (fallback: `GROQ_MODEL_STRONG`), while **deterministic Python** (`report_scoring.py`) computes all aggregate scores and coverage statistics.
3. Reports follow the explicit lifecycle: `generating` → `draft` → `approved` → `published` (or `failed`). Original AI payloads persist immutably inside `aiReport`, separate from `interviewerEdits`. Editing an already-approved report reverts it to `draft`.
4. Publishing requires explicit prior approval (`APPROVAL_REQUIRED` otherwise) and materializes a strictly filtered `candidateView` snapshot omitting private interviewer notes, hidden rubrics, raw overrides, misconceptions, and internal telemetry.
5. Multi-page PDFs (pure-JS PDFKit, zero arbitrary HTML execution) and TXT/JSON transcript exports enforce membership and role-filtered projections (`attachment`, `nosniff`, `no-store`).

---

## Confirmed Decisions vs. Future / Deferred Proposals

| Area | Confirmed Decision (Committed) | Future / Deferred Proposal (Not Yet Committed) |
| :--- | :--- | :--- |
| Frontend stack | `client/` using React, JavaScript, Tailwind CSS | Confirm whether JSDoc type-checking or migration to TypeScript is desired later |
| Backend stack | `server/` using Node.js, Express, MongoDB, Mongoose, Socket.io | Module system (ESM vs. CommonJS) to finalize before Module 1 coding |
| Auth & roles | Per-room roles; JWT access + rotating HTTP-only refresh cookies + revocation | Multi-device session management UI, OAuth/SSO, email verification |
| Gateway boundary | Browser → Node.js → authenticated internal HTTP → FastAPI | mTLS or service mesh if deployed across untrusted networks |
| Long-running jobs | Direct async HTTP with job ID, status tracking, and failure handling | Redis + BullMQ worker queue when load/reliability justifies it |
| File storage | Local disk behind storage abstraction | S3-compatible object storage (e.g., MinIO, R2, AWS S3) before production |
| Database | MongoDB + Mongoose from Module 1/2 onward | Read replicas, archival strategy, backup automation |
| Vector database / RAG | **Not included** without a justified retrieval use case | Potential RAG later: technical docs, question banks, rubrics, cross-interview history |
| STT | Server-side, Groq Whisper chunked initially, behind provider abstraction | Deepgram or other streaming WebSocket STT provider |
| AI evaluation trigger | Manual trigger first, then turn-based (finalized segments + pause detection) | Adaptive rubrics, interviewer coaching metrics, multi-language support |
| Infrastructure | Incremental Redis, BullMQ, Docker; STUN/TURN during WebRTC testing | Full Docker Compose stack, managed observability (OpenTelemetry/Prometheus), CI/CD |
| Quality & safety | Pydantic validation, untrusted-input framing, evidence-grounded reports | Automated LLM evaluation suite (golden datasets, regression checks) in Module 11 |

## Proposed Target Monorepo Directory Structure

```text
nexora/
├── AGENTS.md
├── README.md
├── .gitignore                        # Created in Module 1
├── client/                           # React + JavaScript + Tailwind CSS
│   ├── .env.example
│   ├── package.json
│   ├── vite.config.js
│   ├── index.html
│   └── src/
│       ├── main.jsx
│       ├── App.jsx
│       ├── config/
│       │   └── env.js                # Validated VITE_* config boundary
│       ├── api/                      # HTTP client & interceptors (Module 2+)
│       ├── socket/                   # Socket.io client setup (Module 3+)
│       ├── features/                 # Feature-scoped modules (auth, room, webrtc, ai, reports)
│       ├── components/               # Shared UI components
│       ├── hooks/                    # Shared hooks
│       └── styles/
├── server/                           # Node.js + Express + MongoDB/Mongoose + Socket.io
│   ├── .env.example
│   ├── package.json
│   └── src/
│       ├── index.js                  # Entry point (loads config, starts server)
│       ├── app.js                    # Express app factory (testable without listening)
│       ├── config/
│       │   ├── env.js                # Fail-fast environment validation
│       │   └── constants.js          # Roles, consent states, job statuses (as needed)
│       ├── middleware/               # Error handler, request logging, auth, RBAC
│       ├── modules/                  # Domain modules (auth, rooms, files, consent, ai, reports)
│       ├── sockets/                  # Socket.io server, auth handshake, signaling, channels
│       ├── services/
│       │   ├── storage/              # Storage abstraction (local -> S3)
│       │   └── aiClient/             # Authenticated internal HTTP client to FastAPI
│       ├── models/                   # Mongoose schemas (or colocated in modules/)
│       └── utils/
├── ai-service/                       # Python + FastAPI + LangChain + LangGraph + Pydantic
│   ├── .env.example
│   ├── pyproject.toml                # Python deps & tooling (or requirements.txt — see Module 1)
│   ├── app/
│   │   ├── main.py                   # FastAPI app factory & lifespan
│   │   ├── core/
│   │   │   ├── config.py             # Pydantic BaseSettings fail-fast env validation
│   │   │   ├── security.py           # Internal service auth verification (Module 6+)
│   │   │   └── model_router.py       # Centralized Groq model routing (Module 6+)
│   │   ├── api/
│   │   │   └── routes/               # Internal versioned HTTP routes (/health, /v1/...)
│   │   ├── schemas/                  # Strict Pydantic request/response & LLM output schemas
│   │   ├── providers/
│   │   │   └── stt/                  # STT abstraction (Groq Whisper -> Deepgram)
│   │   ├── workflows/                # LangGraph graphs (questions, live eval, reports)
│   │   ├── prompts/                  # Delimited prompt templates treating inputs as untrusted
│   │   └── services/                 # Resume parsing, evidence grounding, validation helpers
│   └── tests/
└── docs/
    ├── PROJECT_OVERVIEW.md
    ├── REQUIREMENTS.md
    ├── ARCHITECTURE.md
    ├── TECH_STACK.md
    ├── DATABASE_DESIGN.md
    ├── API_DESIGN.md
    ├── AI_WORKFLOWS.md
    ├── ROADMAP.md
    ├── DEVELOPMENT_LOG.md
    ├── decisions/
    │   └── ADR-001-initial-architecture.md
    └── modules/
        └── module-01-plan.md
```

---

## Security Boundaries & Consent Lifecycle

### Trust Boundaries
| Boundary | Enforcement Rule |
| :--- | :--- |
| Browser → `server/` | Untrusted input; validate payloads, authenticate every protected REST call & Socket.io event, explicit CORS allowlist (never `*` with credentials) |
| `server/` → `ai-service/` | Internal credential only; FastAPI never exposed directly to browsers |
| Interviewer vs. Candidate | Backend REST middleware + separate Socket.io channels (`room:<id>` vs. `room:<id>:interviewer`) |
| User content → LLM | Resumes, uploaded files, chat, and transcripts wrapped as untrusted data; Pydantic output validation |

### Consent State Machine (Implemented in Module 8)
```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Active: Both participants grant consent
    Pending --> Denied: Either participant denies
    Active --> Revoked: Either participant revokes or interview ends
    Denied --> Pending: Explicit re-grant
    Revoked --> Active: Both participants explicitly grant again (new sessionId)
```
- AI audio capture and STT transcription run **only** when server-side `overallState === 'active'` and `activeSessionId` matches the chunk's `sessionId`.
- Mid-interview revocation transitions immediately to `revoked`, clears `activeSessionId`, aborts in-flight HTTP STT calls, emits `consent:updated`, rejects subsequent audio requests, discards late results before persistence/broadcast, and lets the normal WebRTC interview continue undisturbed.
- Existing transcript segments follow the configurable TTL retention policy (`TRANSCRIPT_RETENTION_DAYS`, default `30`) plus explicit participant-triggered deletion (`DELETE /api/rooms/:roomId/transcript`).

> **Incremental rule:** Module 1 creates only the minimal skeleton (`config`, health endpoints, error handling, env validation, `.env.example`, `.gitignore`). Feature directories shown above are added strictly when their corresponding module starts.

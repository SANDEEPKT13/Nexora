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

### 5. Consent-Gated Audio Capture & Transcription (Module 8)
1. Both participants explicitly grant consent; `server/` persists the authoritative consent state machine.
2. Each client captures **its own microphone track** in chunks and sends them with room/sequence metadata to `server/`.
3. `server/` verifies live consent + membership, attributes speaker identity from the authenticated session, and forwards audio to `ai-service` via the STT provider abstraction.
4. Segments are stored with speaker label, server-aligned/segment timestamps, and sequence ordering; duplicates and failures are handled explicitly.
5. If either participant revokes consent, `server/` transitions consent to revoked, emits stop signals, and rejects further AI audio/evaluation requests immediately while the WebRTC call continues undisturbed.

### 4. Interviewer-Only AI Evaluation (Modules 7 & 9)
1. Question generation and report generation use job IDs and explicit statuses (`queued` / `processing` / `completed` / `failed`) so the architecture cleanly upgrades to Redis/BullMQ later.
2. Live evaluation begins as **manual trigger** by the interviewer, then evolves to **automatic turn-based evaluation** using finalized segments and speech-pause detection (never fixed rolling-interval LLM calls).
3. Results are emitted exclusively to `room:<roomId>:interviewer` and gated behind interviewer-only REST endpoints.

### 5. Post-Interview Report & Filtered Release (Module 10)
1. `ai-service` produces an evidence-grounded structured report (referencing transcript segments and rubric criteria).
2. The interviewer reviews, optionally edits/approves, and releases a filtered feedback view to the candidate.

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

### Consent State Machine (Module 8)
```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Active: Both participants consent
    Pending --> Declined: Either declines
    Active --> Revoked: Either revokes mid-interview
    Declined --> Pending: Explicit re-request (new prompt)
```
- AI audio capture, STT transcription, and live evaluation run **only** when server-side state is `Active`.
- Mid-interview revocation transitions immediately to `Revoked`, broadcasts a stop signal, rejects subsequent audio/evaluation requests, and lets the normal WebRTC interview continue undisturbed.
- Existing transcript segments follow a clearly disclosed retention/deletion policy (finalized before Module 8).

> **Incremental rule:** Module 1 creates only the minimal skeleton (`config`, health endpoints, error handling, env validation, `.env.example`, `.gitignore`). Feature directories shown above are added strictly when their corresponding module starts.

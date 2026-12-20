# NEXORA 2.0 — API & Real-Time Contract Design

> **Status:** Modules 1–10 REST, Socket.io, and internal FastAPI contracts are **implemented**. Module 11 hardening/observability remains next.

## Architectural Gateway Rule

- **Browser → `server/` (Node.js/Express):** All client REST requests and Socket.io connections terminate at `server/`.
- **`server/` → `ai-service/` (FastAPI):** Authenticated internal HTTP only. The browser must **never** call `ai-service/` directly.

## Response & Error Envelope Convention

Success responses return JSON resource objects or `{ data, meta }`. Error responses use a consistent structure without leaking stack traces in production:

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "Interviewer role required for this resource"
  }
}
```

---

## 1. Public REST API (`server/` — `/api/...`)

| Module | Method & Path | Auth / Role | Purpose |
| :- | :--- | :--- | :--- |
| 1 | `GET /api/health` | Public | Liveness check (`status`, `service`, `env`, `timestamp`; no secrets) |
| 11B | `GET /api/health/ready` | Public | Readiness check reporting MongoDB & internal auth config readiness (`200`/`503`) |
| 11B | `GET /api/health/metrics` | `X-Internal-Service-Token` | Protected in-process metrics snapshot (HTTP, sockets, active rooms, STT, AI tokens/latency, memory) |
| 2 | `POST /api/auth/register` | Public | Create user account (no global role) |
| 2 | `POST /api/auth/login` | Public | Return short-lived JWT access token + set rotating HTTP-only refresh cookie |
| 2 | `POST /api/auth/refresh` | Refresh cookie | Rotate refresh token (reuse revokes family) + issue new access token |
| 2 | `POST /api/auth/logout` | Auth / Cookie | Revoke current refresh token and clear cookie |
| 2 | `GET /api/auth/me` | Access JWT | Return authenticated user profile |
| 3 | `POST /api/rooms` | Access JWT | Create private 1:1 room (`status: "waiting"`); creator assigned `interviewer` |
| 3 | `GET /api/rooms` | Access JWT | List rooms where user holds a `RoomMembership` (`inviteCode` returned only to interviewer) |
| 3 | `POST /api/rooms/join` | Access JWT | Join room via `inviteCode` (atomic 2-participant cap; idempotent for existing members) |
| 3 | `GET /api/rooms/:roomId` | Room member | Fetch room details, participants, caller's per-room role (`inviteCode` interviewer-only) |
| 3 | `GET /api/rooms/:roomId/messages` | Room member | Fetch persisted chat history (`?limit=1..200`, default `100`, chronological) |
| 3 | `POST /api/rooms/:roomId/end` | **Interviewer only** | Transition room to `completed`, broadcast `room:ended` to room |
| 4 | `GET /api/rooms/:roomId/ice-servers` | Room member | Return STUN/TURN ICE config (mints short-lived HMAC-SHA1 TURN credentials when `TURN_SHARED_SECRET` is set) |
| 5 | `POST /api/rooms/:roomId/files` | Room member | Upload shared file (`PDF`, `DOCX`, `TXT`, `PNG`, `JPEG`) with magic-byte check; creates `file` chat message |
| 5 | `POST /api/rooms/:roomId/resume` | **Candidate only** | Upload or replace active **PDF** resume; cleans up prior resume |
| 5 | `GET /api/rooms/:roomId/files` | Room member | List shared file metadata + active resume (never exposes `storageKey`/local paths) |
| 5 | `GET /api/rooms/:roomId/files/:fileId/download` | Room member | Stream file with `attachment`, `nosniff`, and `no-store` headers (scoped to `roomId`) |
| 5 | `DELETE /api/rooms/:roomId/files/:fileId` | Uploader / Interviewer | Delete file record + storage object, emit `file:deleted` |
| 5 | `PATCH /api/rooms/:roomId/preparation` | Role-scoped member | Candidate updates experience/skills/summary; interviewer updates optional `jobDescription` |
| 6 | `POST /api/rooms/:roomId/resume/parse` | Room member | Reads active PDF bytes from storage and parses via internal FastAPI (`processing` lock + stale-result guard) |
| 6 | `GET /api/rooms/:roomId/resume/extracted` | Room member | Returns extracted resume text, page count, warnings, and status (never broadcast via Socket.io) |
| 7 | `POST /api/rooms/:roomId/ai-permission` | **Candidate only** | Grant or revoke explicit permission for external LLM resume/profile analysis |
| 7 | `POST /api/rooms/:roomId/questions/generate` | **Interviewer only** + permission | Runs LangGraph workflow for 10–15 versioned questions (blocks concurrent duplicates) |
| 7 | `GET /api/rooms/:roomId/questions` | **Interviewer only** | Retrieves latest question set and version history |
| 7 | `PATCH /api/rooms/:roomId/questions/reorder` | **Interviewer only** | Reorders questions in the active question set |
| 7 | `PATCH /api/rooms/:roomId/questions/:questionId` | **Interviewer only** | Edit question text/rubric/expected points or mark `asked`/`skipped` |
| 7 | `DELETE /api/rooms/:roomId/questions/:questionId` | **Interviewer only** | Delete a question from the active question set |
| 8 | `GET /api/rooms/:roomId/consent` | Room member | Read current room-specific dual-consent state (`overallState`, `activeSessionId`, `policyVersion`, per-role decisions) |
| 8 | `POST /api/rooms/:roomId/consent` | Room member | Record explicit `grant` / `deny` / `revoke` decision; emits `consent:updated` |
| 8 | `POST /api/rooms/:roomId/transcript/chunks` | Room member + **Active consent** | Rate-limited multipart audio chunk ingestion for STT (deduped via `{roomId, speakerId, chunkId}`; returns `202` if discarded after revocation) |
| 8 | `GET /api/rooms/:roomId/transcript` | Room member | Ordered `completed`/`failed` transcript segments with server-attributed speaker labels and timestamps |
| 8 | `DELETE /api/rooms/:roomId/transcript` | Room member | Delete persisted transcript segments for the room; emits `transcript:deleted` |
| 9 | `POST /api/rooms/:roomId/evaluations` | **Interviewer only** + **Active consent** | Run LangGraph live answer evaluation & follow-ups (`contextHash` cache reuse, `409` on overlap, `202` if discarded on revocation) |
| 9 | `GET /api/rooms/:roomId/evaluations` | **Interviewer only** | List persisted evaluation history (never exposed to candidates) |
| 9 | `PATCH /api/rooms/:roomId/evaluations/:evaluationId/override` | **Interviewer only** | Save separate interviewer notes/status/score overrides without mutating original AI output |
| 9 | `PATCH /api/rooms/:roomId/evaluations/:evaluationId/follow-ups/:followUpId` | **Interviewer only** | Mark a suggested follow-up as `pending` / `asked` / `skipped` / `saved` |
| 10 | `POST /api/rooms/:roomId/reports/generate` | **Interviewer only** + completed + consent | Generate versioned draft report via internal LangGraph workflow (blocks concurrent duplicates with `409`) |
| 10 | `GET /api/rooms/:roomId/reports` | Room member (role-scoped) | Interviewer gets full version history; candidate gets **only latest `published` `candidateView`** |
| 10 | `PATCH /api/rooms/:roomId/reports/:reportId` | **Interviewer only** | Save separate `interviewerEdits` & private notes (preserves immutable `aiReport`; approved resets to `draft`) |
| 10 | `POST /api/rooms/:roomId/reports/:reportId/approve` | **Interviewer only** | Explicitly approve a `draft` report |
| 10 | `POST /api/rooms/:roomId/reports/:reportId/publish` | **Interviewer only** | Publish an `approved` report; materializes filtered `candidateView` and emits `report:published` |
| 10 | `GET /api/rooms/:roomId/reports/:reportId/export/pdf` | Room member (role-filtered) | Stream multi-page PDFKit report (candidate blocked on unpublished reports; omits private notes/rubrics) |
| 10 | `GET /api/rooms/:roomId/reports/export/transcript?format=txt\|json` | Room member | Download authorized transcript export (TXT or JSON; never includes private notes) |
| 11C | `POST /api/jobs` | Room member / **Interviewer** (by type) | Enqueue idempotent background AI job (`resume_parse`, `question_generation`, `report_generation`); ID-only Redis payload; sync fallback when Redis is disabled/down |
| 11C | `GET /api/jobs/:jobId` | Authorized role | Poll background AI job status (`queued` \| `processing` \| `completed` \| `failed`) |
| 11C | `GET /api/jobs/rooms/:roomId` | Room member (role-filtered) | List recent jobs for a room (candidates see only `resume_parse`) |
| 11D | `DELETE /api/rooms/:roomId/data` | **Interviewer only** | Cascading purge of storage objects, resumes, transcripts, questions, evaluations, reports, and queued/stored AI jobs |

---

## 2. Socket.io Authorization Scopes & Events (`server/`)

Every Socket.io handshake validates the JWT access token and resolves `RoomMembership` server-side. Clients **never** choose their own Socket.io room channel.

### Channels
- `room:<roomId>` — Shared events for verified participants (both roles).
- `room:<roomId>:interviewer` — **Strictly interviewer-only** channel. Candidates are never joined to this room.

### Core Events
| Channel | Event | Direction | Purpose |
| :--- | :--- | :--- | :--- |
| `room:<roomId>` | `room:join` / `room:leave` | Client → Server (ack) | Verifies `RoomMembership` in MongoDB; joins shared channel (and interviewer channel strictly for interviewers) |
| `room:<roomId>` | `presence:update` | Server → Room | Online participant `userId[]` list (multi-tab aware via socket-set tracking) |
| `room:<roomId>` | `room:updated` / `room:ended` | Server → Room | Real-time status/participant changes and interview termination |
| `room:<roomId>` | `chat:send` / `chat:message` | Client → Server (ack) → Room | Zod-validated, rate-limited, MongoDB-persisted, idempotent via `clientMessageId` |
| `room:<roomId>` | `chat:typing` | Client → Server → Peer | Rate-limited typing indicator relayed only to peer in same room |
| `room:<roomId>:interviewer` | `copilot:subscribe-check` | Client → Server (ack) | Guarded placeholder verifying interviewer-only access (`INTERVIEWER_ONLY` for candidates) |
| `room:<roomId>` | `webrtc:ready` / `webrtc:offer` / `webrtc:answer` / `webrtc:ice-candidate` | Client ↔ Server → Peer | Validated, rate-limited, room-authorized WebRTC signaling relay (never logs SDP/ICE) |
| `room:<roomId>` | `webrtc:leave` / `webrtc:peer-left` | Client → Server → Peer | Signals call exit or final-tab disconnect so remote peer clears video tile |
| `room:<roomId>` | `media:state` | Client ↔ Server → Peer | Synchronized `{ audioEnabled, videoEnabled, screenSharing }` status (also seeded in `room:join` ack) |
| `room:<roomId>` | `file:shared` / `file:deleted` / `file:resume-updated` | Server → Room | File metadata notifications only (never binary file bytes) |
| `room:<roomId>` | `room:preparation-updated` | Server → Room | Syncs updated candidate profile context or interviewer job description |
| `room:<roomId>` | `ai:permission-updated` | Server → Room | Syncs candidate's explicit AI resume-analysis permission (`pending`/`granted`/`revoked`) |
| `room:<roomId>:interviewer` | `ai:questions-status` / `ai:questions-ready` / `ai:questions-stale` | Server → Interviewer | Strictly interviewer-only question generation status, results, and stale invalidation |
| `room:<roomId>` | `consent:updated` | Server → Room | Authoritative dual-consent state changes, new `activeSessionId`, or stop on revoke/room end (Module 8) |
| `room:<roomId>` | `transcript:segment` | Server → Room | Ordered `completed`/`failed` transcript segment updates (Module 8; silence omitted) |
| `room:<roomId>` | `transcript:deleted` | Server → Room | Notifies participants when stored transcript segments are deleted (`deletedCount`) |
| `room:<roomId>:interviewer` | `ai:evaluation-status` / `ai:evaluation-ready` | Server → Interviewer | Strictly interviewer-only evaluation processing status and completed results (Module 9) |
| `room:<roomId>:interviewer` | `ai:report-ready` | Server → Interviewer | Delivers generated draft/failed performance report to interviewer only (Module 10) |
| `room:<roomId>` | `report:published` | Server → Room | Publication metadata only (`reportId`, `version`, `publishedAt`) — zero private data |
| `room:<roomId>:interviewer` | `ai:job-status` | Server → Interviewer | Planned job progress/error updates (Module 11) |

---

## 3. Internal HTTP API (`server/` → `ai-service/` — `/v1/...`)

All `/v1/*` routes require internal service authentication (header/token verified with constant-time comparison or signed service token — finalized before Module 6).

| Module | Method & Path | Purpose |
| :- | :--- | :--- |
| 1 | `GET /health` | Service liveness check (no secrets, no external calls) |
| 11B | `GET /metrics` | Authenticated (`X-Internal-Service-Token`) internal AI service metrics snapshot (HTTP, STT, LLM tokens/models/latency) |
| 6 | `GET /ready` | Readiness check verifying PyMuPDF availability, internal auth config, Groq key presence, and configured `stt_provider` / `stt_model` |
| 6 | `POST /v1/resumes/parse` | Authenticated (`X-Internal-Service-Token`) multipart PDF byte extraction via PyMuPDF (no paths/URLs, no LLM) |
| 7 | `POST /v1/questions/generate` | Authenticated internal LangGraph workflow generating 10–15 Pydantic-validated questions (strong model tier) |
| 8 | `POST /v1/stt/transcribe-chunk` | Authenticated internal chunked STT via `STTProvider` abstraction (`GroqWhisperProvider`); unconditional temp file cleanup |
| 9 | `POST /v1/evaluations/answer` | Authenticated internal LangGraph live answer evaluation & follow-up workflow (fast model tier, verbatim excerpt check) |
| 10 | `POST /v1/reports/generate` | Authenticated internal LangGraph report workflow with deterministic Python scoring (`GROQ_MODEL_REPORT` or `GROQ_MODEL_STRONG`) |

### Long-Running Job Contract
- `server/` creates an `AIJob` record with `jobId` and `status: "queued"`, then calls `ai-service/` asynchronously.
- On completion, `server/` persists the validated result, marks `status: "completed"`, and notifies authorized room scope (`room:<roomId>:interviewer`).
- On timeout, validation error, or Groq failure, `server/` records a safe `errorCode`/`errorMessage` and marks `status: "failed"`.
- Later, replacing the direct HTTP call with a BullMQ worker keeps the client-facing `POST ...` + `GET /api/jobs/:jobId` contract unchanged.

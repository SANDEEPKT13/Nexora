# NEXORA 2.0 — API & Real-Time Contract Design

> **Status:** Target API blueprint — only health endpoints are built in Module 1. Feature routes and Socket.io events are implemented strictly in their assigned modules.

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
| 2 | `POST /api/auth/register` | Public | Create user account (no global role) |
| 2 | `POST /api/auth/login` | Public | Return short-lived JWT access token + set rotating HTTP-only refresh cookie |
| 2 | `POST /api/auth/refresh` | Refresh cookie | Rotate refresh token (reuse revokes family) + issue new access token |
| 2 | `POST /api/auth/logout` | Auth / Cookie | Revoke current refresh token and clear cookie |
| 2 | `GET /api/auth/me` | Access JWT | Return authenticated user profile |
| 3 | `POST /api/rooms` | Access JWT | Create private 1:1 room (creator assigned `interviewer` or chosen role) |
| 3 | `GET /api/rooms` | Access JWT | List rooms where user holds a `RoomMembership` |
| 3 | `GET /api/rooms/:roomId` | Room member | Fetch room details + caller's per-room role |
| 3 | `POST /api/rooms/:roomId/invite` | Interviewer | Create/rotate invite token for candidate |
| 3 | `POST /api/rooms/join` | Access JWT | Join room via valid invite token |
| 3 | `GET /api/rooms/:roomId/messages` | Room member | Paginated chat history |
| 5 | `POST /api/rooms/:roomId/files` | Room member | Upload resume or shared file (validated MIME + magic bytes + size limit) |
| 5 | `GET /api/rooms/:roomId/files` | Room member | List shared files authorized for caller |
| 5 | `GET /api/rooms/:roomId/files/:fileId/download` | Room member | Authorized file download stream |
| 5 | `DELETE /api/rooms/:roomId/files/:fileId` | Uploader / Interviewer | Delete file record + storage object |
| 7 | `POST /api/rooms/:roomId/questions/generate` | **Interviewer only** | Create async AI job for 10–15 personalized questions |
| 7 | `GET /api/rooms/:roomId/questions` | **Interviewer only** | Retrieve generated questions |
| 8 | `GET /api/rooms/:roomId/consent` | Room member | Read current dual-consent state |
| 8 | `POST /api/rooms/:roomId/consent` | Room member | Record explicit `grant` / `decline` / `revoke` decision |
| 8 | `POST /api/rooms/:roomId/audio-chunks` | Room member + **Active consent** | Submit authenticated participant audio chunk for STT (idempotent via `clientChunkId`) |
| 8 | `GET /api/rooms/:roomId/transcript` | Room member (policy-scoped) | Ordered transcript segments + speaker labels/timestamps |
| 9 | `POST /api/rooms/:roomId/evaluations` | **Interviewer only** + **Active consent** | Trigger manual live answer evaluation (job-backed) |
| 9 | `GET /api/rooms/:roomId/evaluations` | **Interviewer only** | List live evaluations & follow-up suggestions |
| 10 | `POST /api/rooms/:roomId/report/generate` | **Interviewer only** | Create async job for structured post-interview report |
| 10 | `GET /api/rooms/:roomId/report` | **Interviewer only** | Fetch full interviewer report |
| 10 | `POST /api/rooms/:roomId/report/release` | **Interviewer only** | Approve & release filtered candidate feedback |
| 10 | `GET /api/rooms/:roomId/feedback` | Candidate (after release) / Interviewer | Fetch filtered candidate feedback only if released |
| 10 | `GET /api/rooms/:roomId/export` | Authorized role | Export transcript (role/policy-filtered) |
| 10 | `DELETE /api/rooms/:roomId/data` | Authorized owner / policy | Delete room resumes, transcripts, and derived AI artifacts |
| 6–10 | `GET /api/jobs/:jobId` | Job requester / Authorized room role | Poll async AI job status (`queued` \| `processing` \| `completed` \| `failed`) |

---

## 2. Socket.io Authorization Scopes & Events (`server/`)

Every Socket.io handshake validates the JWT access token and resolves `RoomMembership` server-side. Clients **never** choose their own Socket.io room channel.

### Channels
- `room:<roomId>` — Shared events for verified participants (both roles).
- `room:<roomId>:interviewer` — **Strictly interviewer-only** channel. Candidates are never joined to this room.

### Core Events
| Channel | Event | Direction | Purpose |
| :--- | :--- | :--- | :--- |
| `room:<roomId>` | `room:presence` | Server → Client | Join/leave/connection status |
| `room:<roomId>` | `webrtc:offer` / `webrtc:answer` / `webrtc:ice-candidate` | Client ↔ Server → Peer | WebRTC signaling relay |
| `room:<roomId>` | `chat:send` / `chat:message` | Client → Server → Room | Validated real-time chat |
| `room:<roomId>` | `consent:updated` | Server → Room | Authoritative consent state changes (immediate AI stop signal on revoke) |
| `room:<roomId>` | `transcript:segment` | Server → Room | Ordered finalized/failed transcript updates |
| `room:<roomId>:interviewer` | `ai:questions-ready` | Server → Interviewer | Notification that generated questions are ready |
| `room:<roomId>:interviewer` | `ai:evaluation-result` | Server → Interviewer | Live evaluation score, evidence & follow-up suggestions |
| `room:<roomId>:interviewer` | `ai:job-status` | Server → Interviewer | Job progress/error updates for interviewer actions |

---

## 3. Internal HTTP API (`server/` → `ai-service/` — `/v1/...`)

All `/v1/*` routes require internal service authentication (header/token verified with constant-time comparison or signed service token — finalized before Module 6).

| Module | Method & Path | Purpose |
| :- | :--- | :--- |
| 1 | `GET /health` | Service liveness check (no secrets, no external calls) |
| 6 | `GET /v1/health/internal` | Authenticated internal connectivity check |
| 7 | `POST /v1/questions/generate` | Parse untrusted resume text + JD + experience → Pydantic-validated 10–15 questions |
| 8 | `POST /v1/stt/transcribe-chunk` | Transcribe single participant audio chunk via `STTProvider` abstraction |
| 9 | `POST /v1/evaluations/answer` | Run LangGraph conditional evaluation & follow-up workflow (fast model tier) |
| 10 | `POST /v1/reports/generate` | Generate evidence-grounded structured report (strong model tier) |

### Long-Running Job Contract
- `server/` creates an `AIJob` record with `jobId` and `status: "queued"`, then calls `ai-service/` asynchronously.
- On completion, `server/` persists the validated result, marks `status: "completed"`, and notifies authorized room scope (`room:<roomId>:interviewer`).
- On timeout, validation error, or Groq failure, `server/` records a safe `errorCode`/`errorMessage` and marks `status: "failed"`.
- Later, replacing the direct HTTP call with a BullMQ worker keeps the client-facing `POST ...` + `GET /api/jobs/:jobId` contract unchanged.

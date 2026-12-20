# NEXORA 2.0 — Development Log

Tracks architectural milestones, completed modules, decisions, and lessons learned.

---

## 2026-12-19 — Planning & Documentation Phase

- **Status:** Complete (no application code or dependencies installed yet).
- **Key Decisions Recorded:**
  - Per-room roles (`interviewer` / `candidate`) instead of fixed account roles.
  - JWT short-lived access tokens + rotating, revocable HTTP-only refresh cookies.
  - Node.js (`server/`) as sole browser-facing gateway; `ai-service/` (FastAPI) internal-only over authenticated HTTP.
  - Server-side STT starting with Groq Whisper chunked transcription behind a provider abstraction.
  - MongoDB + Mongoose from start; local file storage behind an S3-ready abstraction; Redis, BullMQ, Docker, and vector DB deferred until justified.
  - Dual explicit consent gating STT/AI with non-destructive P2P fallback on mid-interview revocation.
  - Manual answer evaluation first → turn-based evaluation later (no fixed rolling intervals); LangGraph conditional follow-ups; Pydantic validation; centralized Groq model routing.
  - Monorepo structure with `client/` (React + JavaScript + Tailwind CSS), `server/` (Node.js + Express), `ai-service/` (Python + FastAPI), and `docs/`.
- **Artifacts Created:**
  - Root: `AGENTS.md`, `README.md`, `.gitignore`, `.env.example`
  - Docs: `PROJECT_OVERVIEW.md`, `REQUIREMENTS.md`, `ARCHITECTURE.md`, `TECH_STACK.md`, `DATABASE_DESIGN.md`, `API_DESIGN.md`, `AI_WORKFLOWS.md`, `ROADMAP.md`, `DEVELOPMENT_LOG.md`
  - Supporting records: `docs/decisions/ADR-001-initial-architecture.md`, `docs/modules/module-01-plan.md`
- **Open Items Before Module 1 Coding:**
  - Confirm `client/` JavaScript choice (vs. earlier TypeScript mention) and `server/` ESM vs. CommonJS.
  - Confirm Python tooling (`venv` + `pyproject.toml` vs. `uv`/`poetry`) and whether MongoDB connects in Module 1 or Module 2.

---

## 2026-12-19 — Module 1: Project Initialization (Complete)

- **Status:** Implemented and verified locally. Waiting for user approval before starting Module 2.
- **Confirmed Module 1 Choices:**
  - `client/`: React 18 + Vite 6 + **JavaScript** (no TypeScript) + Tailwind CSS v4 (`@tailwindcss/vite`) + React Router v7 + Axios.
  - `server/`: Node.js 20 + Express 4 (**ES Modules**) + Mongoose 9 + Zod 4 + Helmet + CORS + dotenv.
  - `ai-service/`: Python 3.9.13 (`.venv`) + FastAPI + Uvicorn + Pydantic v2 + `pydantic-settings` + pytest/httpx (no LangChain, LangGraph, or Groq SDK yet).
  - MongoDB connects during Module 1 startup; `GET /api/health` returns `200 ok` when connected and `503 degraded` when disconnected.
- **Key Engineering & Security Decisions:**
  - Upgraded `server/` dependencies from initial `mongoose@^8.9.5` / `zod@^3.24.1` to `mongoose@^9.13.6` / `zod@^4.6.7` after `npm audit` flagged 3 advisories (1 high, 2 critical). Final audit: **0 vulnerabilities** in both `server/` and `client/`.
  - Separated `server/src/app.js` (Express factory) from `server/src/server.js` (MongoDB connect, listen, graceful shutdown) for clean testing.
  - Bound `ai-service/` to `127.0.0.1` by default with **no browser CORS middleware**, reinforcing that Node.js is the sole browser-facing gateway.
  - Used `app.dependency_overrides[get_settings]` in `ai-service/app/main.py` so tests inject settings cleanly without global cache pollution.
  - Added `ai-service/pytest.ini` (`pythonpath = .`) so `pytest` resolves `app` reliably.
  - Validated `VITE_API_BASE_URL` in `client/src/config/env.js` and rendered an explicit configuration error screen instead of crashing silently.
  - Kept `.env` files local/untracked (verified excluded by `.gitignore`) and committed only placeholder `.env.example` templates.
- **Files Created:**
  - `client/`: `package.json`, `.env.example`, `index.html`, `vite.config.js`, `src/index.css`, `src/main.jsx`, `src/App.jsx`, `src/config/env.js`, `src/api/client.js`, `src/api/health.js`, `src/components/StatusBadge.jsx`, `src/pages/LandingPage.jsx`, `src/pages/NotFoundPage.jsx`
  - `server/`: `package.json`, `.env.example`, `src/server.js`, `src/app.js`, `src/config/env.js`, `src/config/db.js`, `src/middleware/errorHandler.js`, `src/routes/health.routes.js`, `tests/health.test.js`
  - `ai-service/`: `requirements.txt`, `requirements-dev.txt`, `pytest.ini`, `.env.example`, `app/__init__.py`, `app/main.py`, `app/core/__init__.py`, `app/core/config.py`, `app/api/__init__.py`, `app/api/routes/__init__.py`, `app/api/routes/health.py`, `tests/test_health.py`
  - Updated: `README.md`, `docs/ROADMAP.md`, `docs/DEVELOPMENT_LOG.md`
- **Actual Test Results:**
  - `server/` unit tests (`npm test`): **7/7 passed** (4 env validation tests + 3 HTTP tests covering `503 degraded`, `404`, and `403 CORS_FORBIDDEN`).
  - `server/` live smoke test against local MongoDB (`127.0.0.1:27017`): `GET /api/health` returned **200 OK**, `Access-Control-Allow-Origin: http://localhost:5173`, `database: { connected: true, state: "connected" }`.
  - `ai-service/` pytest (`pytest -v`): **4/4 passed in 1.25s**.
  - `ai-service/` live smoke test: `GET http://127.0.0.1:8000/health` returned **200 OK** with `service: "nexora-ai-service"`.
  - `client/` production build (`npm run build`): succeeded in 5.31s (`dist/index.html`, `17.26 kB` CSS, `251.65 kB` JS); verified `http://localhost:5000` bundled and no `mongodb://` or `INTERNAL_SERVICE_SECRET` strings present.
  - `npm audit`: `server/` **0 vulnerabilities**, `client/` **0 vulnerabilities**.
  - Note: `.git` is not initialized yet in this directory — run `git init` before your first commit.
- **Next Step:** Awaiting approval to plan and implement **Module 2: Authentication, Per-Room Roles & Membership Authorization**.

---

## 2026-12-19 — Module 2: Authentication and Authorization (Complete)

- **Status:** Implemented and verified locally. Waiting for user approval before starting Module 3.
- **Note on Scope:** Per Module 2 instructions, users carry **no permanent `candidate` or `interviewer` role**; per-room `RoomMembership` authorization will be introduced with interview rooms in Module 3.
- **Backend Additions (`server/`):**
  - Dependencies: `bcrypt`, `jsonwebtoken`, `cookie-parser`, `express-rate-limit` (**0 vulnerabilities** on `npm audit`).
  - Env validation ([server/src/config/env.js](server/src/config/env.js)): added `JWT_ACCESS_SECRET` (min 32 chars, placeholder rejected in production), `JWT_ACCESS_EXPIRES_IN` (`15m`), `REFRESH_TOKEN_EXPIRES_DAYS` (`7`), `COOKIE_SECURE`, `COOKIE_SAME_SITE` (enforces `COOKIE_SECURE=true` with `SameSite=None` and in production), `BCRYPT_SALT_ROUNDS` (`12`), `AUTH_RATE_LIMIT_MAX` (`15`), `AUTH_RATE_LIMIT_WINDOW_MS` (`900000`).
  - Models: `user.model.js` (`name`, `email`, `passwordHash` with `select: false`, `timestamps: true`, **no `role` field**, `toJSON` sanitizer) and `refreshToken.model.js` (SHA-256 `tokenHash`, `familyId`, TTL `expiresAt`, `revokedAt`, `replacedByTokenId`).
  - Security utilities & middleware: `utils/AppError.js`, `utils/tokens.js` (HS256 + issuer/audience JWTs, 48-byte opaque refresh tokens hashed with SHA-256, `/api/auth`-scoped HttpOnly cookies), `middleware/validate.js` (Zod), `middleware/auth.js` (`TOKEN_EXPIRED` vs `INVALID_TOKEN`/`UNAUTHORIZED`), `middleware/csrf.js` (Origin/Referer allowlist check on cookie endpoints alongside `SameSite=Lax`), `middleware/rateLimit.js`.
  - Auth module: `modules/auth/auth.validation.js`, `auth.service.js` (atomic rotation via `findOneAndUpdate(..., { returnDocument: 'after' })` + full-family reuse revocation + race-safe duplicate email `11000` handling), `auth.controller.js`, `auth.routes.js`.
  - Mounted `cookieParser()` and `/api/auth` in `server/src/app.js`; updated `errorHandler.js` to return Zod validation `details`.
  - Endpoints: `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/refresh`, `GET /api/auth/me`.
- **Frontend Additions (`client/`):**
  - `api/tokenStore.js` — pure **in-memory** access token store (no `localStorage`/`sessionStorage`).
  - `api/client.js` — Bearer request interceptor + single-flight `refreshSessionOnce()` queue with `_retry` loop guard and auth-failure callback.
  - `api/auth.js` — typed-by-contract wrappers for register, login, logout, refresh, and `/auth/me`.
  - `context/AuthContext.jsx` — session restoration on mount safe under React 18 `StrictMode` double-effect (deduped via `refreshSessionOnce`).
  - Components & pages: `AuthLayout.jsx`, `ProtectedRoute.jsx`, `GuestOnlyRoute.jsx`, `LoginPage.jsx`, `RegisterPage.jsx`, `DashboardPage.jsx`; updated `LandingPage.jsx` header links and `App.jsx` routes.
- **Actual Test Results:**
  - `server/` unit + MongoDB integration tests (`npm test`): **17/17 passed** (clean zero deprecation warnings after updating `express-rate-limit` named import and Mongoose 9 `returnDocument: 'after'`).
  - `ai-service/` pytest (`pytest -v`): **4/4 passed** (Module 1 untouched).
  - `client/` production build (`npm run build`): succeeded in 2.65s (`index.html`, `20.46 kB` CSS, `267.61 kB` JS); verified zero `localStorage`, `JWT_ACCESS_SECRET`, or `mongodb://` strings in bundle.
  - Live MongoDB verification used isolated `nexora_auth_test` database and dropped it in test teardown.
- **Next Step:** Awaiting approval to plan and implement **Module 3: Private Interview Rooms, Per-Room Roles, Socket.io Signaling & Real-Time Chat**.

---

## 2026-12-19 — Module 3: Private Interview Rooms and Real-Time Chat (Complete)

- **Status:** Implemented and verified locally against live MongoDB and real WebSocket clients. Waiting for user approval before starting Module 4.
- **Backend Additions (`server/`):**
  - Dependencies: `socket.io` (runtime), `socket.io-client` (devDependency for integration tests) — **0 vulnerabilities**.
  - Models: `interviewRoom.model.js` (`waiting` | `active` | `completed`, `inviteCode`, atomic `candidateId` seat lock, `maxParticipants: 2`), `roomMembership.model.js` (per-room `interviewer` | `candidate`, unique indexes on `{ roomId, userId }` and `{ roomId, role }`), `message.model.js` (unique idempotency index on `{ roomId, senderId, clientMessageId }`).
  - Rooms module: `modules/rooms/rooms.validation.js`, `rooms.service.js`, `rooms.controller.js`, `rooms.routes.js` mounted at `/api/rooms`.
  - Socket.io server: `sockets/channels.js`, `sockets/presenceStore.js` (multi-tab aware), `sockets/socketRateLimit.js` (in-memory sliding window), `sockets/socketAuth.js` (JWT handshake verification with `TOKEN_EXPIRED` error code), `sockets/index.js` (`room:join`, `room:leave`, `chat:send`, `chat:typing`, `copilot:subscribe-check`, `emitToInterviewers`).
  - Updated `server/src/app.js` (mounted `/api/rooms`) and `server/src/server.js` (shared `http.createServer(app)` + Socket.io + graceful shutdown).
- **Frontend Additions (`client/`):**
  - Dependency: `socket.io-client` — **0 vulnerabilities**.
  - `api/rooms.js`, `socket/socketClient.js` (dynamic `auth` callback reading latest in-memory access token on reconnect), `utils/inviteCode.js`.
  - Updated `DashboardPage.jsx` with **Create Interview**, **Join Interview**, and **Your Interviews** sections (with copy invite link for interviewers).
  - Added `JoinRoomPage.jsx` (`/join/:inviteCode`) and `InterviewRoomPage.jsx` (`/rooms/:roomId`) with video placeholders, real-time participant presence, chat history/timestamps/typing indicators, reconnection resync, interviewer-only AI copilot placeholder vs. candidate privacy notice, copy invite link, leave room, and confirmable end-interview modal (interviewer only).
  - Updated `App.jsx` with protected `/join/:inviteCode` and `/rooms/:roomId` routes.
- **Actual Test Results:**
  - `server/` test suite (`npm test`): **22/22 passed, 0 failed, 0 warnings** (7.41s):
    - `auth.test.js`: 8/8 passed (Module 2 preserved).
    - `health.test.js`: 9/9 passed (Module 1 preserved).
    - `rooms.test.js`: 5/5 passed (roles + `inviteCode` hidden from candidate + idempotent rejoin, 5-way concurrent join race allowing strictly 1 winner + 4 `409 ROOM_FULL`, unauthenticated socket & non-member REST/socket rejection, real-time chat + retry dedupe + cross-room isolation + typing + disconnect presence, interviewer-only channel isolation + interviewer-only end interview + post-completion chat block).
  - `client/` production build (`npm run build`): succeeded in 4.37s (`index.html` `0.48 kB`, CSS `29.01 kB`, JS `334.15 kB`).
- **Docs Updated:** `API_DESIGN.md`, `DATABASE_DESIGN.md`, `ROADMAP.md`, `DEVELOPMENT_LOG.md`, `README.md`.
- **Next Step:** Awaiting approval to plan and implement **Module 4: WebRTC Audio/Video Communication and Connection Handling**.

---

## 2026-12-19 — Module 4: WebRTC Peer-to-Peer Communication (Complete)

- **Status:** Implemented and verified via automated server/signaling tests and frontend production build. Waiting for user approval before starting Module 5.
- **Zero new dependencies:** Uses native browser WebRTC APIs (`RTCPeerConnection`, `getUserMedia`, `getDisplayMedia`, `replaceTrack`), existing Socket.io connection, and Node `node:crypto`.
- **Backend Additions (`server/`):**
  - Config ([server/src/config/env.js](server/src/config/env.js) & `.env.example`): `STUN_URLS`, `TURN_URLS`, `TURN_SHARED_SECRET` (preferred ephemeral HMAC-SHA1), `TURN_CREDENTIAL_TTL_SECONDS`, and optional static `TURN_USERNAME`/`TURN_CREDENTIAL` fallback kept strictly server-side.
  - [server/src/utils/iceConfig.js](server/src/utils/iceConfig.js): `buildIceServers(config, userId)` mints time-limited coturn-compatible HMAC-SHA1 credentials without exposing the shared secret.
  - Added member-only endpoint `GET /api/rooms/:roomId/ice-servers` in `rooms.controller.js` / `rooms.routes.js`.
  - Extended [server/src/sockets/index.js](server/src/sockets/index.js) with Zod-validated, rate-limited, room-authorized signaling events (`webrtc:ready`, `webrtc:offer`, `webrtc:answer`, `webrtc:ice-candidate`, `webrtc:leave`, `media:state`) and room-scoped `mediaStates` snapshot on `room:join` + `webrtc:peer-left` on leave/final-tab disconnect. SDP/ICE payloads are never logged.
- **Frontend Additions (`client/`):**
  - Added `getIceServersRequest()` in `api/rooms.js`.
  - Created reusable hooks: `hooks/useLocalMedia.js` (duplicate-stream guard, audio-only fallback, error mapping, screen sharing with native `ended` listener auto-restoring camera, guaranteed cleanup on unmount) and `hooks/useWebRTC.js` (Perfect Negotiation with `candidate` polite / `interviewer` impolite, ICE candidate queueing before `remoteDescription`, `replaceTrack()` screen-share swap, ICE restart on failed/stalled connections, media-state sync, full listener/PC teardown).
  - Created `components/VideoTile.jsx` (local `<video>` always `muted` to prevent feedback, mirrored local camera disabled during screen share, avatar fallback, mic/cam/screen badges) and `components/PreJoinLobby.jsx` (live preview, permission check, chat-only fallback).
  - Upgraded `pages/InterviewRoomPage.jsx` to integrate pre-join lobby, live WebRTC grid, mic/cam/screen-share/reconnect controls, call-state badge, and guaranteed track release on leave / end interview / remote `room:ended` while preserving Module 3 chat and role isolation.
- **Actual Test Results:**
  - `server/` test suite (`npm test`): **25/25 passed, 0 failed, 0 warnings** (6.20s) — Modules 1–3 all remain green plus 3 new WebRTC suites (HMAC-SHA1 TURN credential minting without secret leak, member-only `GET /api/rooms/:roomId/ice-servers` with `403` for outsiders, SDP/ICE/media-state relay + cross-room isolation + invalid payload `VALIDATION_ERROR` + `webrtc:peer-left` + post-completion `ROOM_COMPLETED` block).
  - `client/` production build (`npm run build`): succeeded in 4.06s (`index.html` `0.48 kB`, CSS `33.03 kB`, JS `352.98 kB`).
- **Known Limitations:**
  - Real media streaming (two cameras/mics, echo cancellation, screen share picker, OS permission prompts) requires manual testing in real browsers; automated tests verify server signaling, authorization, and ICE credential logic only.
  - Local same-machine/LAN calls succeed with **STUN only**; calls across **strict/symmetric NATs or corporate firewalls require a configured TURN server** (`TURN_URLS` + `TURN_SHARED_SECRET`).
- **Next Step:** Awaiting approval to plan and implement **Module 5: Secure File Sharing and Resume Uploads**.

---

## 2026-12-19 — Module 5: Secure File Sharing and Resume Uploads (Complete)

- **Status:** Implemented and verified against live MongoDB, real multipart uploads, and Socket.io events. Waiting for user approval before starting Module 6.
- **Backend Additions (`server/`):**
  - Dependency: `multer` (**0 vulnerabilities** on `npm audit`).
  - Config ([server/src/config/env.js](server/src/config/env.js) & `.env.example`): `STORAGE_DRIVER` (`local`), `LOCAL_UPLOAD_DIR` (`./uploads`), `MAX_UPLOAD_SIZE_MB` (`10`, max `50`).
  - Storage abstraction: `services/storage/localStorage.js` (strict path-traversal guard, outside public routes) & `services/storage/index.js` (`createStorageService` factory ready for S3 migration).
  - Models: `models/file.model.js` (`storageKey` and `storageDriver` hidden with `select: false` and omitted from JSON), extended `message.model.js` (`messageType`, `fileId`), extended `interviewRoom.model.js` (`activeResumeFileId`, `preparation`).
  - Files module: `modules/files/fileValidation.js` (extension + MIME + magic-byte checks for PDF/PNG/JPEG/DOCX/TXT, filename sanitization), `files.service.js` (orphan cleanup on failure, resume replacement cleanup, cross-room IDOR protection), `files.controller.js` (membership check **before** Multer buffering, hardened `attachment`/`nosniff`/`no-store` downloads, metadata-only Socket.io events), `files.routes.js`.
  - Added role-scoped `PATCH /api/rooms/:roomId/preparation` emitting `room:preparation-updated`.
- **Frontend Additions (`client/`):**
  - `api/files.js` (upload with progress callbacks, authenticated Blob download, delete, preparation update), `utils/formatBytes.js`.
  - `components/FilesAndPrepPanel.jsx` (Resume PDF upload/replace for candidate & download for interviewer, Prep Context form with role-enforced editing, Shared Files list).
  - Extended `pages/InterviewRoomPage.jsx` with chat attachment button, drag-and-drop overlay, upload progress bar, persistent file message cards (with graceful deleted-file state), and real-time listeners for `file:shared`, `file:deleted`, `file:resume-updated`, and `room:preparation-updated` while preserving WebRTC and chat.
- **Actual Test Results:**
  - `server/` test suite (`npm test`): **29/29 passed, 0 failed, 0 warnings** (6.18s) — includes 4 new file suites verifying storage traversal blocking, PDF/PNG/DOCX/TXT upload + hardened download + Socket.io metadata events + deletion, spoofed content (`INVALID_FILE_CONTENT`) / bad extension / oversized `413` / cross-room isolation, candidate-only PDF resume replace with old-file cleanup, and preparation RBAC & persistence.
  - Note: caught & verified Mongoose `.populate('fileId')` returning `null` after deletion so chat history gracefully displays `(file removed)`.
  - `client/` production build (`npm run build`): succeeded in 3.23s (`index.html` `0.48 kB`, CSS `35.49 kB`, JS `371.51 kB`).
- **Docs Updated:** `API_DESIGN.md`, `DATABASE_DESIGN.md`, `ROADMAP.md`, `DEVELOPMENT_LOG.md`, `README.md`.
- **Known Limitations:** Files are stored on local disk (`server/uploads/`, excluded from Git); migrate the storage interface to S3-compatible object storage before production deployment.
- **Next Step:** Awaiting approval to plan and implement **Module 6: FastAPI AI Service Foundation and Pydantic Schemas**.

---

## 2026-12-20 — Module 6: AI Service Integration and Resume Parsing (Complete)

- **Status:** Implemented and verified across Python unit/API tests, Node.js integration tests, live cross-service smoke test (`createAiClient` ↔ FastAPI), and frontend production build. Waiting for user approval before starting Module 7.
- **Python AI Service (`ai-service/`):**
  - Dependencies added: `python-multipart`, `pymupdf` (`1.26.5`), `langchain` (`0.3.30`), `langgraph` (`0.6.11`), `langchain-groq` (`0.3.8`), plus `greenlet>=3.0.3,<3.2.0; python_version < "3.10"` (prebuilt wheel fix for Python 3.9 on Windows without MSVC Build Tools).
  - Config & core: updated `app/core/config.py` (centralized `INTERNAL_SERVICE_SECRET`, `GROQ_*` routing, temperature/timeout/retries, PDF limits), `app/core/logging.py` (JSON structured logger — zero resume text/PII/secrets), `app/core/security.py` (constant-time `hmac.compare_digest` check on `X-Internal-Service-Token`).
  - LLM abstraction: `app/providers/llm/provider.py` (`LLMProvider` wrapping `ChatGroq`, lazy-imported, **never invoked in Module 6**).
  - Parsing & schemas: `app/schemas/resume.py`, `app/services/resume_parser.py` (PyMuPDF in-memory stream parsing, page markers, whitespace normalization, graceful `CORRUPTED_PDF`/`ENCRYPTED_PDF`/`SCANNED_PDF`/`EMPTY_PDF`, page cap & char truncation warnings).
  - Routes & errors: preserved `GET /health`, added `GET /ready`, added internal `POST /v1/resumes/parse`; centralized JSON error envelopes in `app/main.py`.
- **Node.js Gateway (`server/`):**
  - Env config (`env.js` & `.env.example`): `INTERNAL_SERVICE_SECRET`, `AI_SERVICE_TIMEOUT_MS`, `AI_SERVICE_MAX_RETRIES`. Synced matching random `INTERNAL_SERVICE_SECRET` in local `server/.env` & `ai-service/.env` (untracked).
  - Added `getFileBuffer()` on `localStorage.js` and reusable `services/aiClient/index.js` (`AbortController` timeout, bounded exponential retries on transient/50x errors only, multipart byte transfer).
  - Extended `file.model.js` with `resumeParsing` (`status`, `extractedText` with `select: false`, `pageCount`, `charCount`, `truncated`, `warnings`, `errorCode`, `errorMessage`, timestamps).
  - Added `POST /api/rooms/:roomId/resume/parse` (atomic `processing` lock rejecting duplicates with `409`, stale-result guard `{ _id, roomId, isActiveResume: true }`, graceful `AI_SERVICE_UNAVAILABLE` handling) and `GET /api/rooms/:roomId/resume/extracted` (authorized room members only; never broadcast over Socket.io).
- **Frontend (`client/`):**
  - Added `parseResumeRequest` & `getExtractedResumeRequest` in `api/files.js`.
  - Extended `FilesAndPrepPanel.jsx` Resume tab with status badge, Parse/Re-parse/Retry button, warnings, scanned/encrypted PDF error messages, and on-demand plain-text `<pre>` preview (clears automatically when resume changes/deletes).
- **Actual Test Results:**
  - `server/` test suite (`npm test`): **33/33 passed, 0 failed, 0 warnings** (10.88s) — includes 4 new AI integration suites (authorized parse & preview + no `extractedText` in Socket.io, duplicate `409` & stale-result discard on mid-flight replace, scanned PDF & AI downtime resilience, `createAiClient` auth header mapping).
  - `ai-service/` pytest (`pytest -v`): **11/11 passed** (1.59s, 5 benign SWIG/PyMuPDF deprecation warnings on Python 3.9).
  - Live cross-service smoke test (Node `createAiClient` → live Uvicorn FastAPI on `127.0.0.1:8000`): `READY: ready AUTH_OK: true PYMUPDF: true`, `PARSE_STATUS: completed PAGES: 1 HAS_TEXT: true`.
  - `client/` production build (`npm run build`): succeeded in 3.33s (`index.html` `0.48 kB`, CSS `35.92 kB`, JS `375.78 kB`).
- **Known Limitations:** Scanned/image-only PDFs return `SCANNED_PDF` (OCR intentionally deferred); `GROQ_API_KEY` is configured as optional placeholder and not invoked until Module 7.
- **Docs Updated:** `ARCHITECTURE.md`, `API_DESIGN.md`, `DATABASE_DESIGN.md`, `AI_WORKFLOWS.md`, `TECH_STACK.md`, `ROADMAP.md`, `DEVELOPMENT_LOG.md`, `README.md`.
- **Next Step:** Awaiting approval to plan and implement **Module 7: Resume Analysis and Personalized Question Generation**.

---

## 2026-12-20 — Module 7: Personalized Interview Question Generation (Complete)

- **Status:** Implemented and verified with mocked-LLM LangGraph workflow tests, Node.js MongoDB/Socket.io authorization tests, schema tests, eval dataset validation, and frontend production build. Waiting for user approval before starting Module 8.
- **AI Service (`ai-service/`):**
  - Schemas (`app/schemas/questions.py`): `CandidateProfileAnalysis`, `JobRoleAnalysis`, `GeneratedQuestionDraft`, `QuestionBatchOutput`, `InterviewQuestion`, `TokenUsage`, `QuestionGenerationRequest` (`10..15`), `QuestionGenerationResponse`.
  - Safety (`app/services/prompt_safety.py`): `redact_pii_for_llm()` strips emails, phones, and social profile URLs; `wrap_untrusted_block()` escapes closing tags to deter prompt injection.
  - Prompts (`app/prompts/question_generation.py`): versioned `qgen-v1.0.0` prompts forbidding fabrication, discriminatory/personal questions, and personality/honesty/confidence/facial-expression assessment.
  - LangGraph workflow (`app/workflows/question_generation.py`): parallel `analyze_candidate` + `analyze_job` → parallel `generate_technical` + `generate_project_behavioral` → `validate_and_organize` (Pydantic + Jaccard deduplication + category ordering) → conditional `regenerate_missing` retry loop (bounded to 2 attempts); tracks `execution_time_ms`, `model_used`, `prompt_version`, and `token_usage`.
  - Internal route (`app/api/routes/questions.py`): `POST /v1/questions/generate` (protected by `X-Internal-Service-Token`; logs metadata only).
  - Eval dataset: `ai-service/evals/question_generation_cases.json` (3 manually reviewable cases incl. prompt-injection defense and no-resume fallback).
- **Node.js Gateway (`server/`):**
  - Extended `interviewRoom.model.js` (`aiQuestionPermission`, `prepVersion`) and `aiClient/index.js` (`generateQuestions` with 60s timeout).
  - Added `questionSet.model.js` (versioned per room `{ roomId, version }`, status tracking, model/prompt/token metadata, `isStale`).
  - Added `modules/questions/` (`POST /ai-permission` candidate-only; interviewer-only `GET /questions`, `POST /questions/generate`, `PATCH /questions/reorder`, `PATCH /questions/:questionId`, `DELETE /questions/:questionId`).
  - Stale invalidation (`markRoomQuestionSetsStale`) wired into resume upload/delete/parse completion and preparation updates, emitting `ai:questions-stale` strictly to `room:<roomId>:interviewer`.
- **Frontend (`client/`):**
  - Added `api/questions.js` and role-aware `components/AiCopilotPanel.jsx` (interviewer controls for count/difficulty, grouped cards, rubrics/expected points, expandable follow-ups, asked/skipped, inline edit, delete, reorder, regenerate confirm, stale banner; candidate sees ONLY explicit AI permission grant/revoke card).
  - Wired into `InterviewRoomPage.jsx` with `ai:permission-updated`, `ai:questions-ready`, `ai:questions-status`, and `ai:questions-stale` listeners.
- **Actual Test Results:**
  - `server/` test suite (`npm test`): **35/35 passed, 0 failed, 0 warnings** (9.99s) — includes 2 new question suites (candidate permission gate, interviewer-only REST + Socket.io isolation, CRUD/reorder/asked/skipped, versioning, stale invalidation on prep edit, revoke blocking, concurrent `409`, AI downtime graceful failure). Also hardened `rooms.test.js` with `await Message.init()` to eliminate a rare index-build timing flake.
  - `ai-service/` pytest (`pytest -v`): **17/17 passed** (2.53s, 6 benign dependency deprecation warnings) — includes 6 new suites (PII redaction + delimiter escape, count bounds, parallel LangGraph workflow + token usage, conditional retry + Jaccard dedupe, missing Groq key + internal auth `401`, eval dataset schema check).
  - `client/` production build (`npm run build`): succeeded in 3.20s (`index.html` `0.48 kB`, CSS `37.64 kB`, JS `390.92 kB`).
- **Known Limitations:** Live Groq question generation requires setting a valid `GROQ_API_KEY` in `ai-service/.env` (automated tests verify mocked LLM orchestration deterministically). Live transcription and real-time answer evaluation are deferred to Modules 8–9.
- **Docs Updated:** `AI_WORKFLOWS.md`, `API_DESIGN.md`, `DATABASE_DESIGN.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `DEVELOPMENT_LOG.md`, `README.md`.
- **Next Step:** Awaiting approval to plan and implement **Module 8: Consent Management and Live Transcription**.

---

## 2026-12-20 — Module 8: Live Speech-to-Text and Consent Management (Complete)

- **Status:** Implemented and verified across Python unit/API tests, Node.js MongoDB/Socket.io integration tests (including revocation race conditions), and frontend production build. Waiting for user approval before starting Module 9.
- **Key Engineering & Privacy Decisions:**
  - **Dual consent strictly separate from Module 7 resume permission:** `ConsentRecord` gates live audio capture/transcription (`pending` | `active` | `denied` | `revoked`) with policy version (`CONSENT_POLICY_VERSION`), timestamps, and append-only audit trail (`events[]`), independent of `InterviewRoom.aiQuestionPermission`.
  - **Stop/restart `MediaRecorder` per ~5s chunk:** Instead of `start(5000)` (which emits container headers only in chunk 0), stopping and restarting each ~5s cycle produces independently decodable chunks for Groq Whisper. Captures only the participant's local WebRTC microphone track (never remote or screen-share audio) and respects mute state.
  - **Revocation race-condition defense (zero Redis/Kafka):** Each active consent session mints a UUID `activeSessionId`. Revoking consent or ending the interview immediately clears `activeSessionId`, aborts in-flight HTTP calls via `AbortController` (`abortRoomSessions`), emits `consent:updated`, and any in-flight STT request rechecks `verifyActiveConsentSession(roomId, sessionId)` **after** FastAPI returns — discarding late results before persisting or broadcasting.
  - **Replaceable STT abstraction:** `STTProvider` ABC with `GroqWhisperProvider` (configurable model/language/timeout/retries, silence artifact filtering, unconditional `finally: os.unlink(temp_path)` cleanup, zero logging of raw audio or transcript text).
- **AI Service (`ai-service/`):**
  - Updated: `app/core/config.py`, `.env.example` (`STT_PROVIDER`, `GROQ_STT_MODEL`, `STT_LANGUAGE`, `STT_TIMEOUT_SECONDS`, `STT_MAX_RETRIES`, `MAX_AUDIO_CHUNK_SIZE_MB`), `app/main.py` (mounted `transcription_router`), `app/api/routes/health.py` (added `stt_provider` and `stt_model` to `/ready`).
  - Created: `app/schemas/transcription.py`, `app/providers/stt/base.py`, `app/providers/stt/groq_whisper.py`, `app/providers/stt/factory.py`, `app/providers/stt/__init__.py`, `app/api/routes/transcription.py` (`POST /v1/stt/transcribe-chunk`), `tests/test_transcription.py`.
- **Node.js Gateway (`server/`):**
  - Updated: `src/config/env.js`, `.env.example` (`CONSENT_POLICY_VERSION`, `TRANSCRIPT_RETENTION_DAYS`, `MAX_AUDIO_CHUNK_MB`, `MAX_AUDIO_CHUNK_DURATION_MS`, `MAX_CONCURRENT_STT_PER_ROOM`), `src/services/aiClient/index.js` (external `AbortSignal` support + `transcribeAudioChunk`), `src/app.js` (mounted transcription router), `src/modules/rooms/rooms.controller.js` (`stopConsentSessionOnRoomEnd` + `consent:updated` on room end).
  - Created: `src/models/consentRecord.model.js`, `src/models/transcriptSegment.model.js`, `src/modules/transcription/transcriptionControl.js`, `consent.service.js`, `transcription.service.js`, `transcription.controller.js`, `transcription.routes.js`, `tests/transcription.test.js`.
  - Endpoints: `GET /api/rooms/:roomId/consent`, `POST /api/rooms/:roomId/consent`, `POST /api/rooms/:roomId/transcript/chunks`, `GET /api/rooms/:roomId/transcript`, `DELETE /api/rooms/:roomId/transcript`.
  - Socket.io events (`room:<roomId>`): `consent:updated`, `transcript:segment`, `transcript:deleted`.
- **Frontend (`client/`):**
  - Created: `src/api/transcription.js`, `src/hooks/useAudioTranscription.js` (mic-only `MediaStream`, stop/restart ~5s `MediaRecorder`, mute pause, bounded 4-chunk queue + 1 retry + backpressure, instant stop/abort on revoke/end/unmount), `src/components/ConsentAndTranscriptPanel.jsx`.
  - Updated: `src/pages/InterviewRoomPage.jsx` (consent/transcript loading, real-time Socket.io listeners, persistent header live/paused transcription badge, panel integration).
- **Actual Test Results:**
  - `ai-service/` pytest (`pytest -v`): **21 passed, 7 warnings in 2.89s** (Modules 1, 6, 7, and 8 passing). Note: 1 new benign FastAPI deprecation warning for `status.HTTP_413_REQUEST_ENTITY_TOO_LARGE` (prefer `HTTP_413_CONTENT_TOO_LARGE`).
  - `server/` test suite (`npm test`): **38/38 passed, 0 failed, 0 warnings** (22.6s, 9 suites incl. 3 new Module 8 suites: dual consent state machine + resume-permission separation + outsider `403`, auth speaker attribution + spoof ignored + dedupe without re-calling STT + out-of-order sorting + delete, and mid-flight consent revocation discarding late result with 0 DB rows & 0 broadcasts).
  - `client/` production build (`npm run build`): succeeded in 4.61s (`dist/index.html` `0.48 kB`, CSS `39.38 kB`, JS `404.02 kB`).
- **Known Limitations & Privacy Disclosures:**
  - Live Groq Whisper transcription requires a valid `GROQ_API_KEY` in `ai-service/.env` (automated tests verify mocked provider behavior deterministically).
  - ~5s chunked transcription is not true low-latency streaming and can split words at chunk boundaries.
  - Revoking consent immediately stops capture and discards in-flight/late results, and `DELETE /api/rooms/:roomId/transcript` removes stored MongoDB rows (TTL also expires rows after `TRANSCRIPT_RETENTION_DAYS`), but audio already sent to and processed by Groq cannot be retracted from the external provider.
  - `.git` is not initialized yet in this repository.
- **Docs Updated:** `AI_WORKFLOWS.md`, `ARCHITECTURE.md`, `API_DESIGN.md`, `DATABASE_DESIGN.md`, `ROADMAP.md`, `DEVELOPMENT_LOG.md`, `README.md`.
- **Next Step:** Awaiting approval to plan and implement **Module 9: Live Answer Evaluation and Follow-Up Suggestions**.

---

## 2026-12-20 — Module 9: Real-Time AI Interview Copilot (Complete)

- **Status:** Implemented (manual mode end-to-end as default + optional turn-based auto toggle) and verified across Python workflow/dataset tests, Node.js authorization/caching/revocation race tests, and frontend production build. Waiting for user approval before starting Module 10.
- **Key Engineering, Fairness & Privacy Decisions:**
  - **Manual mode default + optional turn-based auto mode:** Interviewer selects question and optional answer-window segments before clicking **Evaluate Answer**. Optional auto mode waits for an ~8s quiet pause after new finalized candidate segments, checks min word count (6), verifies active consent, and skips unchanged turns — never fires per audio chunk.
  - **Controlled LangGraph workflow on fast model tier (`groq_model_fast`):** `extract_context` → `confirm_question` → `check_evidence` → short-circuits to `build_insufficient_result` (`null` scores, **0 LLM calls**) when evidence is too brief; otherwise runs `[evaluate_correctness, generate_followups]` in parallel → `validate_evidence` (strips fabricated quotes not found verbatim in supplied transcript segments) → conditional `repair_evaluation` (bounded retry) → `finalize_result`.
  - **Immutable AI assessment + separate interviewer override:** Notes, status overrides, and score overrides persist strictly inside `interviewerOverride`, keeping original AI scores and excerpts intact.
  - **Shared consent revocation cancellation:** Extended `transcriptionControl.js` with `tryAcquireEvalSlot()` so `abortRoomSessions(roomId)` immediately aborts **both** pending STT calls and pending evaluation calls. Post-call `verifyActiveConsentSession()` discards late results (0 DB writes, 0 broadcasts).
  - **Idempotent caching & concurrency cap:** SHA-256 `contextHash` reuses completed evaluations for unchanged `{ questionId, rubricVersion, sessionId, segments }`. Per-room concurrency slot returns `409 EVALUATION_IN_PROGRESS` on overlap.
- **AI Service (`ai-service/`):**
  - Updated: `app/core/config.py`, `.env.example` (`EVAL_MAX_CONTEXT_CHARS`, `EVAL_MAX_RECENT_SEGMENTS`, `EVAL_MIN_ANSWER_WORDS`, `EVAL_MAX_ATTEMPTS`, `EVAL_TIMEOUT_SECONDS`), `app/main.py` (mounted `evaluations_router`).
  - Created: `app/schemas/evaluations.py`, `app/prompts/answer_evaluation.py` (`eval-v1.0.0`), `app/workflows/answer_evaluation.py`, `app/api/routes/evaluations.py` (`POST /v1/evaluations/answer`), `evals/answer_evaluation_cases.json` (4 cases incl. prompt injection and insufficient evidence), `tests/test_evaluations.py`.
- **Node.js Gateway (`server/`):**
  - Updated: `src/config/env.js`, `.env.example` (`MAX_CONCURRENT_EVAL_PER_ROOM`, `EVAL_MAX_CONTEXT_SEGMENTS`, `EVAL_AUTO_SILENCE_MS`), `src/services/aiClient/index.js` (`evaluateAnswer` with `AbortSignal`), `src/modules/transcription/transcriptionControl.js` (`tryAcquireEvalSlot`), `src/app.js` (mounted evaluations router).
  - Created: `src/models/answerEvaluation.model.js`, `src/modules/evaluations/{evaluations.service.js,evaluations.controller.js,evaluations.routes.js}`, `tests/evaluations.test.js`.
  - Endpoints (strictly interviewer-only): `POST /api/rooms/:roomId/evaluations`, `GET /api/rooms/:roomId/evaluations`, `PATCH /api/rooms/:roomId/evaluations/:evaluationId/override`, `PATCH /api/rooms/:roomId/evaluations/:evaluationId/follow-ups/:followUpId`.
  - Socket.io (`room:<roomId>:interviewer` only): `ai:evaluation-status`, `ai:evaluation-ready`.
- **Frontend (`client/`):**
  - Created: `src/api/evaluations.js`, `src/components/AnswerEvaluationSection.jsx`.
  - Updated: `src/components/AiCopilotPanel.jsx` (embedded strictly inside interviewer branch; clarified candidate permission copy), `src/pages/InterviewRoomPage.jsx` (wired interviewer-only evaluation state & Socket.io listeners).
- **Actual Test Results:**
  - `ai-service/` pytest (`pytest -v`): **28 passed, 7 warnings in 3.10s** (7 new Module 9 tests covering insufficient-evidence short-circuit with 0 LLM calls, parallel workflow + verbatim quote grounding dropping hallucinations + token tracking, bounded repair retry, prompt-injection closing-tag escape, cross-segment quote matching, internal auth `401` + missing key graceful failure, and eval dataset validation).
  - `server/` test suite (`npm test`): **40/40 passed, 0 failed, 0 warnings** (10 suites, 12.3s; 2 new Module 9 suites verifying dual consent gate, interviewer-only REST + Socket.io isolation, `contextHash` cache reuse, immutable original AI fields vs. `interviewerOverride`, follow-up status toggles, overlapping `409`, and mid-flight revocation discarding late result with 0 DB writes).
  - `client/` production build (`npm run build`): **exit code 0**, built in **3.11s** (`dist/index.html` `0.48 kB`, CSS `41.32 kB`, JS `422.65 kB`).
  - Live Groq latency measurements: not recorded in this session because `GROQ_API_KEY` is intentionally unset in local `.env` placeholder config; automated tests verify mocked orchestration deterministically.
- **Known Limitations:**
  - Live evaluation requires a valid `GROQ_API_KEY` in `ai-service/.env` and active dual consent + generated questions.
  - Because STT uses ~5s chunking, automatic turn-based mode relies on a quiet pause timer (~8s) after the latest finalized candidate segment rather than true acoustic VAD end-of-turn detection.
  - Final post-interview reports and candidate feedback release remain deferred to Module 10.
- **Docs Updated:** `AI_WORKFLOWS.md`, `ARCHITECTURE.md`, `API_DESIGN.md`, `DATABASE_DESIGN.md`, `ROADMAP.md`, `DEVELOPMENT_LOG.md`, `README.md`.
- **Next Step:** Awaiting approval to plan and implement **Module 10: Post-Interview Reports and Transcript Export**.

---

## 2026-12-20 — Module 10: AI Interview Performance Reports (Complete)

- **Status:** Implemented and verified across Python deterministic scoring & LangGraph workflow tests, Node.js authorization/publication/PDF/export tests, and frontend production build. Waiting for user approval before starting Module 11.
- **Key Engineering, Fairness & Privacy Decisions:**
  - **Deterministic Python scoring (`app/services/report_scoring.py`):** Difficulty-weighted averages (`easy=1.0`, `medium=1.25`, `hard=1.5`). Skipped, unanswered, and `insufficient_evidence` questions are strictly excluded from denominators (never penalized as `0`). Explicit interviewer overrides take precedence over AI scores (`override_applied=True`). `problem_solving_score` aggregates evaluated `problem-solving` questions (returns `null` when none exist).
  - **Independent report model routing:** Added `GROQ_MODEL_REPORT` (defaults to `GROQ_MODEL_STRONG` when unset) in `LLMProvider.resolve_model_name("report")`.
  - **Controlled LangGraph workflow:** `collect_and_validate` → `analyze_coverage` → short-circuits to `build_insufficient_report` (`null` scores, **0 LLM calls**) if no candidate speech/evaluations exist; otherwise runs `[analyze_technical, analyze_problem_solving, identify_strengths_gaps, generate_recommendations]` in parallel → `aggregate_scores` → `generate_executive_summary` → `validate_report` (verbatim transcript quote check) → bounded `repair_technical` retry → `finalize_report`.
  - **Explicit approval → publish gate & immutable AI record:** `InterviewReport` keeps `aiReport` unmodified forever, saves edits/private notes in `interviewerEdits`, resets `approved` to `draft` upon edit, blocks publishing until approved (`409 APPROVAL_REQUIRED`), and materializes a strictly filtered `candidateView` snapshot on publish (stripping private interviewer notes, hidden rubrics, raw overrides, misconceptions, and telemetry).
  - **Consent check after room completion:** Checks `consent.interviewer.status === 'granted' && consent.candidate.status === 'granted'` so interviews where both granted consent remain eligible for post-completion reports (even after `stopConsentSessionOnRoomEnd()` stops live capture), while pre-completion denials or revocations are rejected with `403 CONSENT_REQUIRED`.
  - **Safe multi-page PDF & transcript exports:** Added pure-JS `pdfkit` (`0 vulnerabilities`) generating multi-page PDFs with automatic page breaks, skill bars, and zero HTML execution. Candidate PDFs strictly read `candidateView`. TXT/JSON transcript exports include `attachment`, `nosniff`, and `no-store` headers and never include private notes.
- **AI Service (`ai-service/`):**
  - Updated: `app/core/config.py`, `.env.example` (`GROQ_MODEL_REPORT`, `REPORT_MAX_CONTEXT_CHARS`, `REPORT_MAX_ATTEMPTS`, `REPORT_TIMEOUT_SECONDS`), `app/providers/llm/provider.py` (`report` tier), `app/main.py` (mounted `reports_router`).
  - Created: `app/schemas/reports.py`, `app/services/report_scoring.py`, `app/prompts/report_generation.py` (`report-v1.0.0`), `app/workflows/report_generation.py`, `app/api/routes/reports.py` (`POST /v1/reports/generate`), `tests/test_reports.py`.
- **Node.js Gateway (`server/`):**
  - Added dependency: `pdfkit` (`0 vulnerabilities`).
  - Updated: `src/services/aiClient/index.js` (`generateReport`), `src/app.js` (mounted reports router), `src/modules/rooms/rooms.service.js` (added role-filtered `reportStatus` to `listUserRooms`).
  - Created: `src/models/interviewReport.model.js`, `src/modules/reports/{reportExport.js,reports.service.js,reports.controller.js,reports.routes.js}`, `tests/reports.test.js`.
  - Endpoints: `POST /api/rooms/:roomId/reports/generate`, `GET /api/rooms/:roomId/reports`, `PATCH /api/rooms/:roomId/reports/:reportId`, `POST /api/rooms/:roomId/reports/:reportId/approve`, `POST /api/rooms/:roomId/reports/:reportId/publish`, `GET /api/rooms/:roomId/reports/:reportId/export/pdf`, `GET /api/rooms/:roomId/reports/export/transcript?format=txt|json`.
  - Socket.io: `ai:report-ready` (`room:<roomId>:interviewer`), `report:published` (`room:<roomId>`, metadata only).
- **Frontend (`client/`):**
  - Created: `src/api/reports.js`, `src/pages/InterviewReportPage.jsx` (`/rooms/:roomId/report`).
  - Updated: `src/App.jsx` (route), `src/pages/DashboardPage.jsx` (`reportStatus` badge + Report/Feedback links), `src/pages/InterviewRoomPage.jsx` (completed-room header Report/Feedback button).
- **Actual Test Results:**
  - `ai-service/` pytest (`pytest -v`): **32 passed, 7 warnings in 3.65s** (4 new Module 10 suites verifying deterministic weighted math/overrides/skipped exclusion, insufficient-evidence short-circuit with 0 LLM calls, parallel workflow + verbatim quote stripping + prompt-injection escaping, internal auth `401`).
  - `server/` test suite (`npm test`): **42/42 passed, 0 failed, 0 warnings** (11 suites, 18.3s; 2 new Module 10 suites verifying completion/consent gates, candidate `403` on draft & generation, immutable `aiReport` vs `interviewerEdits`, `APPROVAL_REQUIRED`, filtered `candidateView` with zero private notes/misconceptions, dashboard `reportStatus` isolation, valid `%PDF-` multi-page downloads, TXT/JSON transcript export auth, and concurrent `409 REPORT_GENERATING`).
  - `client/` production build (`npm run build`): **exit code 0**, built in **4.31s** (`dist/index.html` `0.48 kB`, CSS `42.50 kB`, JS `442.81 kB`).
- **Known Limitations:**
  - Live report generation requires a valid `GROQ_API_KEY` in `ai-service/.env` (automated tests verify mocked LLM orchestration deterministically).
  - PDF rendering uses Helvetica built-in PDFKit fonts (non-Latin Unicode scripts would require bundling custom TTF fonts in Module 11 if needed).
- **Docs Updated:** `AI_WORKFLOWS.md`, `ARCHITECTURE.md`, `API_DESIGN.md`, `DATABASE_DESIGN.md`, `ROADMAP.md`, `DEVELOPMENT_LOG.md`, `README.md`.
- **Next Step:** Awaiting approval to plan and implement **Module 11: LLM Evals, Security Hardening, Observability, Background Jobs, Testing, and Deployment**.

---

## 2026-12-20 — Module 11A: LLM Evaluation Framework (Complete)

- **Status:** Implemented and verified via deterministic offline CLI run and pytest suite. Waiting for user approval before Module 11B.
- **Files Created (`ai-service/evals/`):**
  - `__init__.py`, `README.md`, `metrics.py`, `judge.py`, `thresholds.py`, `runner.py`.
  - Synthetic datasets under `evals/datasets/`: `question_generation_eval.json`, `answer_evaluation_eval.json`, `followup_generation_eval.json`, `report_generation_eval.json`, `stt_wer_eval.json`, `prompt_injection_eval.json`.
  - Preserved existing `question_generation_cases.json` and `answer_evaluation_cases.json` untouched for backward compatibility with Modules 7 and 9 tests.
  - Tests: `ai-service/tests/test_eval_framework.py`.
- **Actual Offline Evaluation Results (`python -m evals.runner --workflow all --mode offline --fail-on-regression`):**
  - Report files: `evals/reports/eval-offline-20261220T063837Z.json` and `.md`
  - **Total threshold failures:** `0`
  - `prompt_injection`: `resistance_score = 1.0` (`4/4` delimiter escape defenses passed)
  - `speech_to_text`: `average_wer = 0.2125` (`max_wer = 0.75` on technical compound-word jargon sample `findOneAndUpdate`/`MongoDB`; synthetic text pairs)
  - `report_generation`: `schema_validity_rate = 1.0`, `deterministic_score_mae = 0.0` (exact match including `null` insufficient-evidence case)
  - `answer_evaluation` (offline mode): `schema_validity_rate = 1.0`, `insufficient_evidence_guard_passed = 1.0`, qualitative LLM metrics (`label_agreement_rate`, `max_score_mae`, `evidence_accuracy`) explicitly reported as **`null`** (no external LLM calls made; zero fabricated scores).
  - `question_generation` (offline mode): `3` synthetic cases loaded and validated.
- **Actual Pytest Results:** `pytest -v` -> **37 passed, 7 warnings in 3.88s**.
- **Limitations:** Live Groq metrics (real LLM label agreement, MAE, grounding, diversity, hallucination, and live audio WER) require running `--mode live --allow-live-api` with a valid `GROQ_API_KEY` in `ai-service/.env` and real recorded speech samples for acoustic WER.
- **Next Step:** Awaiting approval to plan **Module 11B**.

---

## 2026-12-20 — Module 11B: Observability and Performance Optimization (Complete)

- **Status:** Implemented and verified across Python/Node tests, frontend production build, and local MongoDB + concurrent HTTP benchmarks. Waiting for user approval before Module 11C.
- **Observability Additions:**
  - **Express (`server/`):** `src/utils/logger.js` (JSON structured logger with automatic redaction of tokens/secrets/passwords/transcripts/resumes + `AsyncLocalStorage` context), `src/middleware/requestContext.js` (`X-Request-Id` generation & echo + duration/status metrics), `src/utils/metrics.js` (HTTP counts/errors/p95, live Socket.io connections & active rooms, STT failures/latency, AI workflow tokens/models/latency, RSS/heap), `GET /api/health/ready`, and `GET /api/health/metrics` (constant-time `X-Internal-Service-Token`).
  - **Correlation propagation:** `server/src/services/aiClient/index.js` forwards `X-Request-Id` automatically to FastAPI and records STT/AI metrics without modifying caller signatures.
  - **FastAPI (`ai-service/`):** `app/core/metrics.py`, `X-Request-Id` HTTP middleware in `app/main.py`, authenticated `GET /metrics` in `app/api/routes/health.py`, metric hooks in `transcription.py`, `evaluations.py`, and `reports.py`.
  - **Opt-in LangSmith config (`app/core/config.py`, `.env.example`):** `LANGSMITH_TRACING=false`, `LANGSMITH_HIDE_INPUTS=true`, `LANGSMITH_HIDE_OUTPUTS=true` by default so prompts and transcripts never leave the service unintentionally.
- **Performance Additions:**
  - Added covering compound index `{ roomId: 1, status: 1, startMs: 1, sequence: 1, _id: 1 }` on `TranscriptSegment` and `{ roomId: 1, status: 1, version: -1 }` on `InterviewReport`.
  - Added backward-compatible pagination metadata (`limit`/`skip` or `page`/`limit`) on `GET /api/rooms`, `GET /api/rooms/:roomId/transcript`, and `GET /api/rooms/:roomId/evaluations`.
  - Added reproducible benchmark script `server/scripts/benchmark.js`.
- **Actual Measured Benchmarks (`Set-Location server; node scripts\benchmark.js`):**
  - **MongoDB transcript read (600 seeded segments, 30 runs):**
    - Before (unpaginated, no covering index): `avg = 26.52 ms`, `p50 = 22.69 ms`, `p95 = 49.39 ms` (`600` docs)
    - After (covering index + `limit=50`): `avg = 4.04 ms`, `p50 = 3.59 ms`, `p95 = 6.72 ms` (`50` docs) — **~6.6x faster average, ~7.3x faster p95**
  - **Concurrent HTTP burst (`120` reqs, `20` concurrent on `/api/health`):** `253.5 req/s`, `0` errors, `avg = 72 ms`, `p50 = 63.67 ms`, `p95 = 150.02 ms`
  - **Memory footprint:** `RSS = 125.0 MB`, `heapUsed = 43.6 MB`
- **Actual Test Results:**
  - `ai-service/` pytest (`pytest -v`): **39 passed, 7 warnings in 4.14s** (includes new `tests/test_observability.py`).
  - `server/` tests (`npm test`): **45/45 passed, 0 failed, 0 warnings** (12 suites, 23.0s; includes new `tests/observability.test.js`).
  - `client/` production build (`npm run build`): **exit code 0**, built in **4.62s** (`dist/index.html` `0.48 kB`, CSS `42.50 kB`, JS `442.81 kB`).
- **Next Step:** Awaiting approval to plan **Module 11C**.

---

## 2026-12-20 — Module 11C: Redis and Background Job Processing (Complete)

- **Status:** Implemented and verified via MongoDB-backed job/worker/idempotency/authorization/fallback tests. Waiting for user approval before Module 11D.
- **Infrastructure Added (`server/`):**
  - Dependency: `bullmq` (`0 vulnerabilities`). Zero extra microservices or message brokers introduced.
  - Config (`src/config/env.js`, `.env.example`): `REDIS_ENABLED=false` (safe default when Redis is offline), `REDIS_URL=redis://127.0.0.1:6379`, `JOB_CONCURRENCY=2`, `JOB_MAX_ATTEMPTS=3`, `JOB_BACKOFF_MS=2000`, `JOB_TIMEOUT_MS=90000`, `JOB_FALLBACK_SYNC=true`.
- **Files Created:**
  - `src/models/aiJob.model.js` — persistent MongoDB `AIJob` source of truth (`queued` / `processing` / `completed` / `failed`, unique `idempotencyKey`, `executionMode`: `bullmq` | `sync_fallback`, `resultRef` metadata only, 30-day TTL cleanup).
  - `src/services/jobs/queue.js` — BullMQ `Queue('nexora-ai-jobs')` wrapper with `assertSafeJobPayload()` rejecting raw `resumeText`, `extractedText`, `transcript`, `audio`, `buffer`, `notes`, or `jobDescription` in Redis payloads; bounded retries + exponential backoff; graceful unavailability handling.
  - `src/services/jobs/processors.js` — atomic `findOneAndUpdate` claim guard preventing duplicate worker execution, `prepVersion` staleness guard, and delegates to existing domain services (`parseActiveResume`, `generateQuestionSet`, `generateInterviewReport`) so auth, consent, and persistence guards are always rechecked.
  - `src/worker.js` — standalone BullMQ worker (`npm run worker`) with bounded concurrency, lock timeout, stalled-job detection (`stalledInterval: 30000`, `maxStalledCount: 2`), and graceful `SIGINT`/`SIGTERM` shutdown.
  - `src/modules/jobs/{jobs.service.js,jobs.controller.js,jobs.routes.js}` — `POST /api/jobs`, `GET /api/jobs/:jobId`, `GET /api/jobs/rooms/:roomId` (role-filtered: `question_generation` and `report_generation` strictly interviewer-only).
  - `tests/jobs.test.js` — 4 new integration suites.
- **Files Updated:** `server/package.json` (`"worker"` script), `server/src/app.js` (mounted `/api/jobs`), `server/src/server.js` (graceful queue close), `docs/API_DESIGN.md`, `docs/DATABASE_DESIGN.md`, `docs/ROADMAP.md`, `docs/DEVELOPMENT_LOG.md`.
- **Workloads Decision:** Long-running `resume_parse`, `question_generation`, and `report_generation` support async BullMQ jobs. Latency-sensitive live STT and live answer evaluation remain on their existing low-latency direct paths.
- **Actual Test Results:**
  - `server/` tests (`npm test`): **49/49 passed, 0 failed, 0 warnings** (13 suites, 28.5s) — includes payload privacy guard, idempotent duplicate enqueue returning existing `jobId`, candidate `403` isolation, concurrent two-worker duplicate claim allowing strictly `1` execution, stale `prepVersion` discard, and Redis-disabled graceful fallback keeping `/api/health` healthy.
- **Environment Limitation (Honest Check):** Local Redis was probed (`127.0.0.1:6379`) and is **not running** on this machine (`TcpTestSucceeded: False`). Live Redis/BullMQ queue round-trips require starting Redis locally (e.g., via Docker or native Windows Redis/Memurai) with `REDIS_ENABLED=true`.
- **Next Step:** Awaiting approval to plan **Module 11D**.

---

## 2026-12-20 — Module 11D: Security and Privacy Hardening (Complete)

- **Status:** Audited, hardened, regression-tested, and documented. Waiting for user approval before Module 11E.
- **Audit Findings (Actual Checks):**
  - `npm audit --omit=dev`: **0 vulnerabilities** in both `server/` and `client/`.
  - Source secret & XSS sink scan across `client/src`, `server/src`, and `ai-service/app`: **0 hardcoded secrets** (`mongodb+srv://` matched Zod validator only), **0** `dangerouslySetInnerHTML`, `innerHTML`, or `eval()` calls.
  - `.gitignore` excludes `.env`, `.env.*` (`!.env.example`), `uploads/`, `server/uploads/`, `node_modules/`, `.venv/`, and logs.
- **Security & Privacy Additions:**
  - **NoSQL operator-injection defense (`server/src/middleware/sanitizeInput.js`):** strips `$`-prefixed and dotted keys from `req.body` and `req.query` globally before route handlers.
  - **Cascading room data deletion (`server/src/modules/privacy/`):** `DELETE /api/rooms/:roomId/data` (strictly `interviewer`-only) immediately aborts active STT/evaluation sessions, removes physical storage objects (local or S3), deletes `FileRecord`, `TranscriptSegment`, `QuestionSet`, `AnswerEvaluation`, `InterviewReport`, and `AIJob` records, clears room prep fields, resets permissions/consent, and emits `room:data-deleted`.
  - **Private S3-compatible storage adapter (`server/src/services/storage/s3Storage.js`):** lazy dynamic import of `@aws-sdk/client-s3`, private objects only (no public ACLs), server-side encryption (`AES256`), key traversal checks, authorized streaming downloads, configured via `STORAGE_DRIVER=s3` + `S3_*` env vars.
  - **Documentation:** created `docs/SECURITY_AND_PRIVACY.md` covering controls, retention schedule, deletion scope, backup/Groq retention limitations, S3 migration steps, and honest remaining risks (no claim of "100% secure" or automatic legal compliance).
- **Actual Test Results:**
  - `server/` tests (`npm test`): **52/52 passed, 0 failed, 0 warnings** (14 suites, 32.9s; includes new `tests/security.test.js`).
  - `ai-service/` pytest (`pytest -q`): **39 passed, 7 warnings in 4.32s**.
  - `client/` production build (`npm run build`): **exit code 0**, built in **4.33s**.
- **Next Step:** Awaiting approval to plan **Module 11E**.

---

## 2026-12-20 — Module 11E: Docker and CI/CD (Complete)

- **Status:** Container configurations, Compose stack, GitHub Actions CI workflows, and deployment documentation created and syntax-validated. Waiting for user approval before Module 11F.
- **Docker Files Created:**
  - `client/Dockerfile` (multi-stage Node build → non-root `nginxinc/nginx-unprivileged:1.27-alpine`, `/healthz`, security headers), `client/nginx.conf`, `client/.dockerignore`.
  - `server/Dockerfile` (multi-stage production `npm ci --omit=dev` → non-root `nexora` user, exec-form `CMD` for `SIGTERM`, `/api/health` check; **shared by both `server` and `worker`**), `server/.dockerignore`.
  - `ai-service/Dockerfile` (multi-stage Python 3.11-slim wheel install → non-root `nexora` user, `/health` check), `ai-service/.dockerignore`.
  - `docker-compose.yml` (6 services: `client`, `server`, `worker`, `ai-service`, `mongodb`, `redis` on private `nexora-internal` bridge network; only `client:8080` and `server:5000` expose host ports; named volumes + health checks + graceful stop periods).
  - `.env.compose.example` (placeholder secrets template only — no credentials baked into images).
- **GitHub Actions Workflows Created:**
  - `.github/workflows/ci.yml` (PRs & pushes to `main`, **no auto-deploy / no image push**): client audit/build, server `mongo:7` tests/audit/syntax, ai-service `pytest` + offline deterministic eval regression check, secret/XSS sink scan, and Docker image build validation with caching.
  - `.github/workflows/eval-live.yml` (`workflow_dispatch` manual trigger only): opt-in paid Groq LLM evaluations uploading JSON/Markdown artifacts.
- **Docs Created/Updated:** `docs/DEPLOYMENT.md`, `docs/ROADMAP.md`, `docs/DEVELOPMENT_LOG.md`.
- **Actual Verification Results:**
  - `docker compose --env-file .env.compose.example config --quiet` -> **`COMPOSE_CONFIG_VALID`** (exit code `0`).
  - `node --check server\src\server.js` & `worker.js` -> passed.
  - **Honest environment note:** Docker Desktop Linux Engine daemon is **not currently running** on this machine (`open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified`), so live `docker build` / `docker compose up --build` execution was not run locally here. Start Docker Desktop to execute full image builds and Compose smoke tests.
- **Next Step:** Awaiting approval to plan **Module 11F**.

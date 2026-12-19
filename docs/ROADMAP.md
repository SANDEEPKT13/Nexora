# NEXORA 2.0 — Incremental Development Roadmap

Each module is planned, approved, implemented, tested, and documented before starting the next. **Do not implement future modules prematurely.**

| # | Module | Core Scope | Must Wait Until Later | Status |
| :- | :--- | :--- | :--- | :--- |
| 1 | **Monorepo Skeleton, Env Validation & Config Boundaries** | `.gitignore`, `client/` (React/Vite/JS/Tailwind/Router/Axios + landing page + health status), `server/` (Express ESM + Mongoose + Zod + `app.js`/`server.js` + `/api/health`), `ai-service/` (FastAPI + Pydantic Settings + `/health`), service `.env.example` templates | Auth models, Socket.io, WebRTC, file uploads, LangChain/LangGraph/Groq | Complete |
| 2 | **Authentication, Per-Room Roles & Membership Authorization** | `User` (no fixed role), hashed `RefreshToken` rotation + family reuse detection, bcrypt, short-lived JWT access tokens + HttpOnly cookies, Zod validation, CSRF Origin defense, rate limiting, `AuthContext`, Axios single-flight refresh, login/register/dashboard UI, protected routes | Room membership creation (assigned per interview room starting in Module 3), Socket.io, WebRTC, AI calls | Complete |
| 3 | **Private Interview Rooms, Socket.io Signaling & Chat** | `InterviewRoom`, `RoomMembership`, `Message` models, atomic 2-participant cap, invite codes, REST room APIs, JWT-authenticated Socket.io, real-time chat with deduplication/history, presence, typing indicators, interviewer-only channel, dashboard Create/Join/History, `InterviewRoomPage` with media/copilot placeholders | WebRTC media streams, STT, file uploads, AI hints | Complete |
| 4 | **WebRTC Audio/Video & Connection Handling** | Native `RTCPeerConnection` (Perfect Negotiation), ICE candidate queuing, `useLocalMedia` + `useWebRTC` hooks, pre-join preview lobby, mute/camera/screen-share (`replaceTrack` + auto-restore), media-state sync, ICE restart, server-issued `GET /api/rooms/:roomId/ice-servers` (short-lived HMAC TURN support) | Recording, STT, file uploads, AI calls | Complete |
| 5 | **Secure File Sharing & Resume Uploads** | Multer memory buffer + magic-byte validation (`PDF`, `DOCX`, `TXT`, `PNG`, `JPEG`; resume PDF-only), local storage abstraction (S3-ready) with traversal guard, `File` model, chat attachment messages, Socket.io metadata notifications, candidate resume replace, persisted room preparation context (experience/skills/summary/JD) | Resume LLM parsing, embeddings, RAG, AI question gen | Complete (awaiting approval for Module 6) |
| 6 | **FastAPI AI Service Foundation & Pydantic Schemas** | Authenticated internal HTTP boundary (Node → FastAPI), job-ID/status contract, centralized Groq model router config, strict Pydantic schemas, prompt-injection delimiters | Live STT, automated eval workflows | Not started |
| 7 | **Resume Analysis & Personalized Question Generation** | Safe resume text extraction, untrusted-data framing, generation of 10–15 tailored questions by role/experience/resume, interviewer-only storage & delivery | Live audio transcription | Not started |
| 8 | **Consent Management & Live Transcription** | Dual-consent state machine + mid-interview revocation, per-participant audio chunk capture, STT provider abstraction (Groq Whisper first), speaker attribution, timestamps, dedupe/error handling | Automatic answer evaluation | Not started |
| 9 | **Live Answer Evaluation & Follow-Up Suggestions** | Manual interviewer-triggered evaluation first, LangGraph conditional workflow for follow-ups, interviewer-only delivery, then turn-based trigger (finalized segments + pause detection) | Post-interview report release | Not started |
| 10 | **Post-Interview Reports & Transcript Export** | Evidence-grounded structured report (strengths, weaknesses, recommendations, rubric), interviewer review & filtered candidate release, transcript export, data deletion controls | Production deployment hardening | Not started |
| 11 | **LLM Evals, Security, Observability, Jobs & Deployment** | LLM evaluation dataset/checks, security audit & rate-limit tuning, structured logging/metrics, Redis + BullMQ if justified, S3-compatible storage migration, Docker/CI/CD, automated tests | — | Not started |

## Guiding Checkpoints

- **Before Module 4:** Confirm STUN/TURN testing environment (local `coturn` vs. managed TURN credentials).
- **Before Module 6:** Confirm exact Groq model IDs for fast vs. strong routing tiers and internal service auth scheme.
- **Before Module 8:** Finalize transcript retention/deletion wording shown in the consent dialog when consent is revoked mid-interview.
- **Before Module 11:** Evaluate whether traffic/latency actually justifies Redis/BullMQ or a vector database (RAG).

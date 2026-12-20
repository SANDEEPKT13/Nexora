# NEXORA 2.0 — Technology Stack

Every dependency must justify its complexity. This document distinguishes **confirmed choices** from **deferred infrastructure**.

## Core Stack (Confirmed)

| Layer | Technology | Role | Why Chosen / Trade-Off |
| :--- | :--- | :--- | :--- |
| Frontend | React, JavaScript, Tailwind CSS (Vite) | Browser UI, WebRTC peer connection, Socket.io client | Fast iteration and learning focus; confirm JSDoc/TS preference later if desired |
| App Backend | Node.js, Express.js | Primary gateway, REST API, auth, RBAC, consent state, storage orchestration | Single browser-facing trust boundary; strong async I/O for real-time coordination |
| Real-Time | Socket.io, WebRTC, STUN/TURN | Signaling, chat, presence, scoped interviewer-only events, P2P audio/video | Socket.io gives rooms/reconnects out of the box; WebRTC keeps media low-latency peer-to-peer |
| Database | MongoDB, Mongoose | Users, rooms, memberships, refresh tokens, transcripts, jobs, reports | Flexible document schemas fit evolving interview/report structures cleanly |
| AI Backend | Python (3.9+), FastAPI, PyMuPDF (`fitz`) | Internal-only AI API, validation, in-memory PDF resume parsing (no OCR yet) | Fast/reliable PDF text extraction without sending untrusted files to LLMs prematurely |
| AI Orchestration | LangChain (`langchain-groq`), LangGraph, Pydantic v2 | Configured `LLMProvider` abstraction & strict API contracts (`greenlet<3.2` pinned for Python 3.9 Windows wheels) | LangGraph ready for conditional workflows (Module 9); Pydantic enforces strict contracts |
| LLM & Initial STT | Groq API (LLMs + Whisper) | Fast/strong model routing for eval/questions/reports; initial chunked STT | Low latency for live workflows; Whisper behind an abstraction allows swapping later |
| File Storage (Dev) | Local disk behind storage interface | Resumes and shared room files | Zero infra overhead during dev; interface isolates S3 migration |

## Model Routing Strategy (Centralized in `ai-service`)

Exact Groq model IDs are configured via environment variables / centralized config (no model names scattered across handlers):

- **Fast tier:** Live answer evaluation and follow-up question suggestions (prioritize low latency and cost).
- **Strong tier:** Pre-interview personalized question generation and post-interview structured performance reports (prioritize reasoning depth and rubric adherence).
- **STT tier:** Groq Whisper chunked transcription behind `STTProvider` interface.

## Deferred / Incremental Infrastructure

| Technology | Current Status | Introduce When |
| :--- | :--- | :--- |
| S3-compatible Object Storage (e.g., MinIO, R2, AWS S3) | Deferred (interface designed in Module 5) | Before production deployment or multi-instance server hosting |
| Redis | Deferred | Multi-instance Socket.io adapter, distributed rate limiting, or BullMQ queues are needed |
| BullMQ | Deferred | Direct async HTTP + job-ID polling can no longer handle load, retries, or crash recovery reliably |
| Vector Database / RAG | Not included | A concrete retrieval need emerges (rubric library, question bank, technical reference docs, cross-interview analysis) |
| Docker / Compose | Deferred | Helpful for reproducible `coturn`, MongoDB, MinIO, or deployment packaging |
| `coturn` / Managed TURN | Needed in Module 4 | Testing WebRTC across strict/symmetric NATs where STUN alone fails |

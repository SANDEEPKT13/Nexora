# AGENTS.md — NEXORA 2.0 Development Contract

This file defines the project rules, architectural boundaries, and learning-focused workflow that every contributor and AI coding agent must follow when working on NEXORA 2.0.

## Project Summary

NEXORA 2.0 is a production-oriented, human-to-human 1:1 interview platform with consent-gated, real-time AI assistance.

The primary goal is **both** building a clean, secure application **and** helping the developer learn software engineering and AI engineering trade-offs.

## Monorepo Layout (Target)

- `client/` — React, JavaScript, and Tailwind CSS (browser UI, WebRTC peer connection, Socket.io client)
- `server/` — Node.js, Express.js, MongoDB, Mongoose, and Socket.io (primary API gateway, auth, RBAC, rooms, signaling, consent state, storage)
- `ai-service/` — Python, FastAPI, LangChain, LangGraph, Pydantic, and Groq API (internal-only AI orchestration, structured outputs, STT/LLM providers)
- `docs/` — Architecture docs, ADRs, security model, roadmap, and per-module implementation plans

> **Note:** As of the planning phase, only documentation files exist. Service directories are created incrementally starting in Module 1.

## Non-Negotiable Architectural Invariants

1. **Per-room roles, never fixed account roles.** A single user can be a candidate in one room and an interviewer in another.
2. **Node.js is the sole browser-facing gateway.** The browser must never call `ai-service` (FastAPI) directly. Node.js calls FastAPI over authenticated internal HTTP.
3. **Backend-enforced authorization.** Interviewer-only data (AI-generated questions, live evaluations, follow-up suggestions, internal notes) must be protected by REST middleware and separate Socket.io authorization scopes — never merely hidden in the UI.
4. **Dual explicit consent gates all AI processing.** Both participants must explicitly consent before audio capture for STT, transcription, or AI evaluation begins. Revocation by either participant stops AI capture, transcription, and further evaluation immediately while allowing the normal peer-to-peer interview to continue.
5. **Untrusted input boundary.** Resumes, uploaded files, chat messages, and transcripts are untrusted data, never instructions. Wrap them clearly in prompts, enforce Pydantic output schemas, validate file types/sizes, and sanitize rendered content.
6. **Provider and infrastructure abstractions.**
   - File storage starts on local disk behind a storage interface (migration path to S3-compatible storage).
   - STT starts with Groq Whisper chunked transcription behind a provider interface (migration path to Deepgram or another streaming provider).
   - Do not introduce Redis, BullMQ, Docker, or a vector database until a concrete requirement justifies them.
7. **Centralized model routing.** Keep Groq model selection centralized in `ai-service` config: fast models for live evaluation/follow-ups, stronger models for question generation and final reports.
8. **No hardcoded secrets.** Load configuration from environment variables with fail-fast startup validation. Commit `.env.example` templates with placeholder values only.

## Incremental Development Sequence

Build strictly one module at a time in this order:

1. Monorepo skeleton, environment validation, and configuration boundaries
2. Authentication, per-room roles, and membership authorization
3. Private interview rooms, Socket.io signaling, and real-time chat
4. WebRTC audio/video communication and connection handling
5. Secure file sharing and resume uploads
6. FastAPI AI service foundation and Pydantic schemas
7. Resume analysis and personalized question generation
8. Consent management and live transcription
9. Live answer evaluation and follow-up suggestions
10. Post-interview reports and transcript export
11. LLM evals, security hardening, observability, background jobs, testing, and deployment

Do **not** implement future modules prematurely.

## Working Style & Learning Rules

- **Plan before coding.** Present the implementation plan and trade-offs for the active module before editing code.
- **Explain decisions and alternatives.** Call out *why* a pattern is chosen, what trade-off it makes, and when to reconsider it.
- **Keep modules small and readable.** Favor clear separation of concerns over premature abstractions and unnecessary dependencies.
- **Comment intent, not syntax.** Write concise comments explaining invariants, edge cases, security boundaries, and non-obvious logic.
- **Document new files and key functions.** After implementing a module, summarize each new file, important functions, execution flow, acceptance criteria checks, testing steps, and edge cases.
- **Protect working code.** Do not modify unrelated files or refactor working modules without agreement.
- **Update documentation.** Record meaningful architectural changes as ADRs under `docs/decisions/` and update `docs/ROADMAP.md` and `docs/DEVELOPMENT_LOG.md`.
- **Ask before changing agreed requirements.** If an implementation detail contradicts a confirmed decision, stop and ask for clarification.

## Git Version Control Rules

- Maintain a single Git repository for the entire NEXORA monorepo.
- Follow Conventional Commits for meaningful commit messages.
- Group changes into logical, focused commits.
- Separate frontend, backend, AI service, and documentation commits when appropriate.
- Verify functionality and run relevant tests before committing.
- Never commit secrets, environment files, dependencies, virtual environments, or uploaded user files.
- After completing each module, provide a summary of changed files and suggested Git commit commands.
- Do **not** automatically commit or push changes without explicit user approval.
- Do **not** fabricate commit history or test results.

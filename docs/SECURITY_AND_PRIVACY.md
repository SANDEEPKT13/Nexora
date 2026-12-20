# NEXORA 2.0 — Security & Privacy Guide (Module 11D)

> **Honest posture statement:** Security hardening reduces risk across known threat vectors, but **no application should claim to be "100% secure" or automatically legally compliant** without formal external penetration testing, legal/GDPR/CCPA counsel review, and production infrastructure hardening (TLS, WAF, IAM, backups, secret rotation).

## 1. Security Controls Verified

| Area | Implemented Control |
| :--- | :--- |
| **Auth & sessions** | Short-lived HS256 JWT access tokens in JS memory only (never `localStorage`), opaque rotating refresh tokens stored as SHA-256 hashes in HttpOnly cookies scoped to `/api/auth`, reuse detection revokes entire token family |
| **CSRF / CORS / Headers** | Explicit Origin allowlist (never `*` with credentials), Origin/Referer check on cookie endpoints, `helmet()` security headers |
| **Per-room RBAC & BOLA** | Every REST route and Socket.io event validates `RoomMembership` server-side; interviewer-only content isolated to `room:<roomId>:interviewer` and interviewer-only endpoints |
| **NoSQL injection & validation** | Zod schemas on REST and Socket.io payloads + defense-in-depth `sanitizeNoSqlInput` middleware stripping `$` and `.` keys |
| **XSS prevention** | Zero `dangerouslySetInnerHTML`, `innerHTML`, or `eval()` in source code; PDFKit renders plain text with zero HTML execution |
| **File upload safety** | Membership checked before Multer buffering, extension + MIME + magic-byte checks, UUID storage keys, path-traversal guards, `attachment`/`nosniff`/`no-store` downloads |
| **Internal gateway boundary** | FastAPI bound to `127.0.0.1` with no browser CORS; constant-time `X-Internal-Service-Token` verification on `/v1/*` and `/metrics` |
| **AI & prompt-injection defense** | Direct PII redaction, XML delimiter escaping, strict Pydantic output schemas, verbatim quote anti-fabrication checks, zero-LLM short-circuits for insufficient evidence |
| **Dependency hygiene** | `npm audit --omit=dev` -> **0 vulnerabilities** in both `server/` and `client/` |

## 2. Retention & Deletion Policy

| Artifact | Default Retention | Deletion Trigger |
| :--- | :--- | :--- |
| Raw audio chunks | **Not stored** — held in temporary file only during Whisper call, deleted unconditionally in `finally:` | Immediate |
| Transcript segments | `TRANSCRIPT_RETENTION_DAYS` (default **30 days**, MongoDB TTL index) | `DELETE /api/rooms/:roomId/transcript` or `DELETE /api/rooms/:roomId/data` |
| Uploaded resumes & shared files | Until deleted or replaced | Resume replacement, file delete, or `DELETE /api/rooms/:roomId/data` |
| Extracted resume text | Deleted/invalidated whenever resume is replaced or deleted | Resume replace/delete or `DELETE /api/rooms/:roomId/data` |
| `QuestionSet`, `AnswerEvaluation`, `InterviewReport` | Until deleted | `DELETE /api/rooms/:roomId/data` |
| `AIJob` queue records | **30 days** (MongoDB TTL index); Redis retains completed 24h / failed 7d (IDs only) | `DELETE /api/rooms/:roomId/data` |

### Cascading Deletion (`DELETE /api/rooms/:roomId/data`)
Restricted strictly to the room's verified `interviewer`. Immediately aborts in-flight STT/evaluation HTTP calls, removes physical storage objects (local or S3), deletes MongoDB records across files/transcripts/questions/evaluations/reports/jobs, clears room preparation fields, and resets AI consent/permission state.

## 3. External Provider & Backup Limitations

- **Groq API (LLM & Whisper STT):** Audio chunks, redacted resume text, and transcript excerpts sent after explicit consent/permission cannot be retracted or deleted from Groq once processed. Disclose this clearly prior to consent.
- **Database backups:** Deleting records from live MongoDB does not instantaneously purge encrypted historical backups until those backups rotate past their retention window.
- **LangSmith tracing:** Disabled by default (`LANGSMITH_TRACING=false`, `LANGSMITH_HIDE_INPUTS=true`, `LANGSMITH_HIDE_OUTPUTS=true`). Never enable prompt/transcript capture against real candidate interviews without explicit disclosure.

## 4. Production File Storage (S3-Compatible Adapter)

Switch from local disk (`STORAGE_DRIVER=local`) to private S3-compatible object storage (AWS S3, Cloudflare R2, MinIO) without changing application routes:

```powershell
# 1. Install AWS SDK in server/
npm --prefix server install @aws-sdk/client-s3

# 2. Configure server/.env (keep bucket PRIVATE — block all public access)
STORAGE_DRIVER=s3
S3_BUCKET=your-private-nexora-bucket
S3_REGION=us-east-1
S3_ENDPOINT=                  # Optional: R2/MinIO endpoint URL
S3_FORCE_PATH_STYLE=false     # Set true for MinIO
S3_SSE=AES256                 # Server-side encryption enabled by default
# Prefer IAM instance/task role over static keys when deployed on AWS
```

Objects are always written without public-read ACLs and downloaded strictly through authenticated Express streaming endpoints.

## 5. Remaining Risks to Track (Post-Module 11D)

- Redis/rate-limit counters are currently in-memory per Express instance when running multiple replicas (use Redis-backed rate-limit store in multi-node production).
- Live TLS termination, HTTP HSTS tuning, WAF/DDoS protection, automated encrypted DB backups, and regular external security audits must be configured in the deployment environment.
- Ensure `GROQ_API_KEY`, `JWT_ACCESS_SECRET`, `INTERNAL_SERVICE_SECRET`, and `TURN_SHARED_SECRET` are stored in a managed secrets vault and rotated periodically.

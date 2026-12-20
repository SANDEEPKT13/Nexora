# NEXORA 2.0 — Database Design (Target Schema Blueprint)

> **Status:** `users`, `refresh_tokens`, `interviewrooms`, `roommemberships`, `messages`, `files`, `questionsets`, `consentrecords`, `transcriptsegments`, `answerevaluations`, and `interviewreports` are **implemented** (Modules 2–10).

## Design Principles

- **Per-room roles live on `RoomMembership`**, never on `User`.
- **Refresh tokens are stored hashed** with family tracking for rotation and reuse detection.
- **Consent transitions are audited** with timestamps so AI processing can always be verified against historical consent state.
- **Transcript segments are ordered documents** (not a single unbounded array inside `Room`) to prevent hitting MongoDB's 16 MB document limit and to support incremental writes, deduplication, and deletion.
- **Interviewer-only data is stored separately or projected strictly** so accidental serialization to candidate endpoints is harder.
- **Long-running AI tasks use an `AIJob` collection** so direct async HTTP today transitions smoothly to BullMQ workers later.

## Core Collections (Planned)

### 1. `users` (Module 2)
- `_id`, `name`, `email` (unique, lowercase, indexed), `passwordHash` (`select: false`)
- `createdAt`, `updatedAt`
- **Invariant:** No fixed `role` field (`candidate` / `interviewer`).

### 2. `refresh_tokens` (Module 2)
- `_id`, `userId` (ref `users`), `tokenHash` (unique, indexed), `familyId` (indexed)
- `expiresAt` (TTL index), `revokedAt`, `replacedByTokenId`, `userAgent` / `ip` (optional metadata)
- `createdAt`
- **Invariant:** Reusing an already-rotated token revokes the entire `familyId`.

### 3. `interviewrooms` (`InterviewRoom` — Updated in Module 5)
- `_id`, `title`, `jobRole`, `inviteCode` (unique, uppercase random `NX-XXXX-XXXX`, indexed)
- `createdBy` (ref `users`, indexed), `candidateId` (ref `users`, default `null`, indexed — atomic seat claim!)
- `maxParticipants` (immutable `2`), `status` (`waiting` | `active` | `completed`, indexed)
- `activeResumeFileId` (ref `files`, default `null`), `prepVersion` (monotonic integer incremented on resume/prep edits)
- `aiQuestionPermission`: `{ status ('pending' | 'granted' | 'revoked'), updatedAt, updatedBy }`
- `preparation`: `{ candidateExperienceLevel, candidateSkills[], candidateSummary, jobDescription, updatedAt }`
- `startedAt`, `endedAt`, `endedBy` (ref `users`), `createdAt`, `updatedAt`
- **Concurrency invariant:** Joining executes an atomic `findOneAndUpdate({ _id, status: { $ne: 'completed' }, candidateId: null, createdBy: { $ne: userId } }, ...)` so standalone MongoDB enforces the 2-participant cap under concurrent joins without multi-document transactions.

### 4. `roommemberships` (`RoomMembership` — Implemented in Module 3)
- `_id`, `roomId` (ref `interviewrooms`, indexed), `userId` (ref `users`, indexed), `role` (`interviewer` | `candidate`), `joinedAt`
- `createdAt`, `updatedAt`
- Unique compound indexes:
  - `{ roomId: 1, userId: 1 }` — prevents duplicate memberships
  - `{ roomId: 1, role: 1 }` — enforces max 1 interviewer and 1 candidate per room at DB level

### 5. `messages` (`Message` — Updated in Module 5)
- `_id`, `roomId` (ref `interviewrooms`, indexed), `senderId` (ref `users`), `senderRole` (`interviewer` | `candidate`)
- `clientMessageId` (required string for idempotent retries), `content` (trimmed, 1..2000 chars)
- `messageType` (`text` | `file`, default `text`), `fileId` (ref `files`, default `null`)
- `createdAt`
- Unique compound index: `{ roomId: 1, senderId: 1, clientMessageId: 1 }` — prevents duplicate persisted messages
- Query index: `{ roomId: 1, createdAt: 1, _id: 1 }` — deterministic chronological history

### 6. `files` (`FileRecord` — Updated in Module 6)
- `_id`, `roomId` (ref `interviewrooms`, indexed), `uploadedBy` (ref `users`), `uploaderRole` (`interviewer` | `candidate`)
- `purpose` (`shared` | `resume`), `originalName` (sanitized display name), `storageKey` (unique UUID key, `select: false`), `storageDriver` (`local` | `s3`, `select: false`)
- `mimeType` (verified), `extension`, `sizeBytes`, `isActiveResume` (boolean), `uploadedAt`
- `resumeParsing`: `{ status ('pending' | 'processing' | 'completed' | 'failed'), extractedText (select: false), pageCount, charCount, truncated, warnings[], errorCode, errorMessage, processingStartedAt, processedAt }`
- Index: `{ roomId: 1, purpose: 1, uploadedAt: -1 }`
- **Security invariants:** `storageKey`/`storageDriver` are never serialized; `extractedText` is excluded from default queries and Socket.io broadcasts, and deleted whenever the resume is replaced or removed.

### 7. `consentrecords` (`ConsentRecord` — Implemented in Module 8)
- `_id`, `roomId` (ref `interviewrooms`, unique, indexed)
- `overallState` (`pending` | `active` | `denied` | `revoked`)
- `activeSessionId` (UUID string when `active`, `null` otherwise)
- `policyVersion` (e.g., `consent-v1.0`), `createdAt`, `updatedAt`
- `interviewer`, `candidate`: `{ userId, status ('pending' | 'granted' | 'denied' | 'revoked'), updatedAt }`
- `events[]`: append-only audit trail `{ actorId, actorRole, action ('granted' | 'denied' | 'revoked' | 'session_started' | 'session_stopped'), sessionId, policyVersion, timestamp }`
- **Invariant:** Separate from Module 7's `aiQuestionPermission`. Audio transcription is permitted **only** when `overallState === 'active'` and `activeSessionId` matches the request's `sessionId`.

### 8. `transcriptsegments` (`TranscriptSegment` — Implemented in Module 8)
- `_id`, `roomId` (ref `interviewrooms`, indexed), `transcriptionSessionId` (indexed)
- `speakerId` (ref `users`), `speakerName`, `speakerRole` (`interviewer` | `candidate`) — strictly derived from authenticated `RoomMembership`
- `chunkId` (string, max 100), `sequence` (int ≥ 0)
- `text` (max 10,000 chars), `startMs`, `endMs`, `durationMs`, `processedAt`
- `status` (`completed` | `silence` | `failed`), `errorCode`, `errorMessage`
- `expiresAt` (TTL index `{ expireAfterSeconds: 0 }`, driven by `TRANSCRIPT_RETENTION_DAYS`)
- Unique compound index: `{ roomId: 1, speakerId: 1, chunkId: 1 }` — prevents duplicate segments on retry
- Query index: `{ roomId: 1, startMs: 1, sequence: 1, _id: 1 }` — deterministic chronological ordering even for out-of-order STT responses

### 9. `aijobs` (`AIJob` — Implemented in Module 11C)
- `_id`, `jobId` (unique), `idempotencyKey` (unique), `roomId` (ref `interviewrooms`, indexed), `requestedBy` (ref `users`)
- `type` (`resume_parse` | `question_generation` | `report_generation`), `executionMode` (`bullmq` | `sync_fallback`)
- `status` (`queued` | `processing` | `completed` | `failed`), `resourceVersion`, `options` (no raw PII/files)
- `attempts`, `maxAttempts`, `resultRef` (metadata IDs only), `errorCode`, `errorMessage`, `startedAt`, `completedAt`, `expiresAt` (TTL 30d)
- **Privacy invariant:** Raw resumes, transcripts, notes, and audio are NEVER placed in Redis job payloads.

### 10. `questionsets` (`QuestionSet` — Implemented in Module 7, Interviewer-Only)
- `_id`, `roomId` (ref `interviewrooms`, indexed), `version` (unique per room `{ roomId, version }`), `createdBy`
- `resumeFileId` (ref `files`), `prepVersion`, `status` (`pending` | `processing` | `completed` | `failed`)
- `requestedCount` (`10..15`), `difficulty` (`easy` | `medium` | `hard` | `mixed`)
- `questions[]`: `{ id, questionText, category, difficulty, relevantReference, rationale, expectedAnswerPoints[], evaluationRubric, followUpQuestions[], status ('pending'|'asked'|'skipped'), order }`
- `candidateAnalysis`, `jobAnalysis`, `modelUsed`, `promptVersion`, `executionTimeMs`, `tokenUsage`, `attempts`, `warnings[]`, `isStale`, `errorCode`, `errorMessage`, `generatedAt`
- **Authorization invariant:** Strictly interviewer-only via REST and `room:<roomId>:interviewer` Socket.io channel.

### 11. `answerevaluations` (`AnswerEvaluation` — Implemented in Module 9, Interviewer-Only)
- `_id`, `roomId` (ref `interviewrooms`, indexed), `createdBy` (ref `users`), `transcriptionSessionId` (indexed)
- `questionSetId` (ref `questionsets`), `questionId`, `questionTextSnapshot`, `rubricVersion`, `triggerMode` (`manual` | `auto`)
- `status` (`processing` | `completed` | `failed`), `relevantSegmentIds[]`, `contextHash` (SHA-256 for idempotent cache reuse)
- Immutable AI output: `aiEvaluationId`, `answerSummary`, `assessmentStatus` (`correct` | `partially_correct` | `incorrect` | `insufficient_evidence`), `technicalScore` (nullable 0–10), `completenessScore` (nullable 0–10), `correctConcepts[]`, `missingConcepts[]`, `misconceptions[]`, `supportingExcerpts[]`, `interviewerFeedback`, `limitations[]`, `updatedInterviewSummary`, `followUpItems[]` (`{ id, text, rationale, focus, status: 'pending' | 'asked' | 'skipped' | 'saved' }`)
- Separate `interviewerOverride`: `{ status, technicalScore, completenessScore, notes, updatedAt, updatedBy }`
- Telemetry: `modelUsed`, `promptVersion`, `executionTimeMs`, `tokenUsage`, `attempts`, `warnings[]`, `errorCode`, `errorMessage`, `evaluatedAt`
- Indexes: `{ roomId: 1, createdAt: -1 }`, `{ roomId: 1, questionId: 1, contextHash: 1, transcriptionSessionId: 1 }`
- **Authorization invariant:** Strictly interviewer-only via REST and `room:<roomId>:interviewer`.

### 12. `interviewreports` (`InterviewReport` — Implemented in Module 10)
- `_id`, `roomId` (ref `interviewrooms`, indexed), `version` (unique compound `{ roomId, version }`), `createdBy` (ref `users`)
- `status` (`pending` | `generating` | `draft` | `approved` | `published` | `failed`)
- `aiReportId`, `aiReport` (immutable original AI JSON output)
- `interviewerEdits`: `{ executiveSummary, strengths[], areasForImprovement[], learningRecommendations[], interviewerNotes, updatedAt, updatedBy }`
- `candidateView`: explicit filtered snapshot materialized strictly on `publish` (omits private notes, hidden rubrics, raw overrides, misconceptions, and internal telemetry)
- `approvedAt`, `approvedBy`, `publishedAt`, `publishedBy`, `modelUsed`, `promptVersion`, `executionTimeMs`, `tokenUsage`, `errorCode`, `errorMessage`, `generatedAt`

## Retention & Deletion Strategy (Target)

- Deletion endpoints remove `files` (and underlying storage object), `transcript_segments`, `interview_questions`, `answer_evaluations`, and `interview_reports` for a room/request.
- Consent revocation immediately halts new writes to `transcript_segments` and `answer_evaluations`. Prior segment retention/purge behavior is explicitly disclosed prior to consent (final default option confirmed before Module 8).

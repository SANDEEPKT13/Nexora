# NEXORA 2.0 — Database Design (Target Schema Blueprint)

> **Status:** Planning blueprint — Mongoose models are **not** implemented yet. Models are created strictly in the module that needs them (starting in Module 2).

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

### 3. `rooms` (Module 3)
- `_id`, `title`, `jobRole`, `experienceLevel`, `status` (`scheduled` | `active` | `ended` | `archived`)
- `createdBy` (ref `users`), `joinCodeHash` or signed invite token metadata
- `scheduledAt`, `startedAt`, `endedAt`, `createdAt`, `updatedAt`

### 4. `room_memberships` (Module 2–3)
- `_id`, `roomId` (ref `rooms`), `userId` (ref `users`), `role` (`interviewer` | `candidate`)
- `joinedAt`, `leftAt`, `status` (`invited` | `active` | `removed`)
- Unique compound index: `{ roomId: 1, userId: 1 }`
- **Invariant:** Max 1 active interviewer and 1 active candidate for 1:1 interview rooms (enforced server-side).

### 5. `messages` (Module 3)
- `_id`, `roomId` (ref `rooms`, indexed), `senderId` (ref `users`), `content` (validated/bounded)
- `createdAt`
- Compound index: `{ roomId: 1, createdAt: 1 }`

### 6. `files` (Module 5)
- `_id`, `roomId` (ref `rooms`, indexed), `uploadedBy` (ref `users`), `purpose` (`resume` | `shared`)
- `originalName` (display only, sanitized), `storageKey` (random server key), `storageDriver` (`local` | `s3`)
- `mimeType` (verified), `sizeBytes`, `extractedTextStatus`, `createdAt`, `deletedAt`

### 7. `consent_records` (Module 8)
- `_id`, `roomId` (ref `rooms`, unique per current state OR append-only `consent_events` + current summary on room)
- `state` (`pending` | `active` | `declined` | `revoked`)
- `participants`: per-user `{ userId, decision, updatedAt, policyVersion }`
- `events`: append-only audit trail (`granted`, `declined`, `revoked`, `re_requested`)
- **Invariant:** AI audio capture and evaluation require `state === "active"`.

### 8. `transcript_segments` (Module 8)
- `_id`, `roomId` (ref `rooms`), `speakerId` (ref `users`), `speakerRole` (`interviewer` | `candidate`)
- `sequence` (monotonic or per-speaker sequence), `clientChunkId` (for idempotent deduplication)
- `text`, `startMs`, `endMs`, `status` (`final` | `incomplete` | `failed`)
- Unique compound index: `{ roomId: 1, speakerId: 1, clientChunkId: 1 }`
- Query index: `{ roomId: 1, startMs: 1, sequence: 1 }`

### 9. `ai_jobs` (Module 6–10)
- `_id`, `roomId` (ref `rooms`, indexed), `requestedBy` (ref `users`)
- `type` (`question_generation` | `answer_evaluation` | `final_report`)
- `status` (`queued` | `processing` | `completed` | `failed`)
- `modelTier` (`fast` | `strong`), `errorCode`, `errorMessage` (safe, no secrets)
- `startedAt`, `completedAt`, `createdAt`

### 10. `interview_questions` (Module 7 — Interviewer-Only)
- `_id`, `roomId` (ref `rooms`, indexed), `jobId` (ref `ai_jobs`)
- `questions`: array of validated items `{ id, category, difficulty, question, rationale, rubricHints }`
- `visibility`: strictly `interviewer`

### 11. `answer_evaluations` (Module 9 — Interviewer-Only)
- `_id`, `roomId` (ref `rooms`, indexed), `jobId` (ref `ai_jobs`)
- `triggerType` (`manual` | `turn_based`), `questionRef`, `transcriptSegmentIds`
- `score`, `dimensions`, `summary`, `evidenceQuotes`, `followUpSuggestions`
- `visibility`: strictly `interviewer`

### 12. `interview_reports` (Module 10)
- `_id`, `roomId` (ref `rooms`, unique), `jobId` (ref `ai_jobs`)
- `interviewerReport`: full structured assessment (strengths, weaknesses, rubric scores, evidence segment IDs, recommendations, internal notes)
- `candidateFeedback`: explicit filtered snapshot/projection (released only when `releasedToCandidate === true`)
- `releasedToCandidate` (boolean), `releasedAt`, `releasedBy` (ref `users`)

## Retention & Deletion Strategy (Target)

- Deletion endpoints remove `files` (and underlying storage object), `transcript_segments`, `interview_questions`, `answer_evaluations`, and `interview_reports` for a room/request.
- Consent revocation immediately halts new writes to `transcript_segments` and `answer_evaluations`. Prior segment retention/purge behavior is explicitly disclosed prior to consent (final default option confirmed before Module 8).

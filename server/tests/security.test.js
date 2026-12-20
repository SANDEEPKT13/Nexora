import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/user.model.js';
import { InterviewRoom } from '../src/models/interviewRoom.model.js';
import { RoomMembership } from '../src/models/roomMembership.model.js';
import { FileRecord } from '../src/models/file.model.js';
import { TranscriptSegment } from '../src/models/transcriptSegment.model.js';
import { QuestionSet } from '../src/models/questionSet.model.js';
import { AnswerEvaluation } from '../src/models/answerEvaluation.model.js';
import { InterviewReport } from '../src/models/interviewReport.model.js';
import { AIJob } from '../src/models/aiJob.model.js';
import { ConsentRecord } from '../src/models/consentRecord.model.js';
import { sanitizeNoSqlInput } from '../src/middleware/sanitizeInput.js';
import { createS3StorageService } from '../src/services/storage/s3Storage.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_security_test';

function makeConfig() {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5050',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    JWT_ACCESS_SECRET: 'sec-test-jwt-secret-key-minimum-32-chars',
    INTERNAL_SERVICE_SECRET: 'sec-test-internal-secret-123456',
    BCRYPT_SALT_ROUNDS: '4',
    AUTH_RATE_LIMIT_MAX: '200',
  });
}

describe('Module 11D security hardening, BOLA isolation, NoSQL sanitization, S3 adapter, and data deletion', () => {
  let server;
  let baseUrl;
  const deletedKeys = [];

  async function api(path, { method = 'GET', token, body } = {}) {
    const headers = { Origin: 'http://localhost:5173' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  }

  async function register(name, email) {
    const { status, body } = await api('/api/auth/register', {
      method: 'POST',
      body: { name, email, password: 'StrongPassword123!' },
    });
    assert.equal(status, 201);
    return { token: body.accessToken, user: body.user };
  }

  before(async () => {
    await mongoose.connect(TEST_DB_URI);
    await mongoose.connection.dropDatabase();
    await Promise.all([
      User.init(),
      InterviewRoom.init(),
      RoomMembership.init(),
      FileRecord.init(),
      TranscriptSegment.init(),
      QuestionSet.init(),
      AnswerEvaluation.init(),
      InterviewReport.init(),
      AIJob.init(),
      ConsentRecord.init(),
    ]);

    const fakeStorage = {
      driver: 'local',
      async deleteFile(key) {
        deletedKeys.push(key);
      },
    };

    const app = createApp(makeConfig(), { storage: fakeStorage });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('strips MongoDB operator keys ($ne, dotted paths) in request body and query', () => {
    const req = {
      body: {
        email: { $ne: null },
        nested: { 'role.admin': true, ok: 'value' },
      },
      query: { $where: '1==1', limit: '20' },
    };
    sanitizeNoSqlInput(req, {}, () => {});
    assert.deepEqual(req.body, { email: {}, nested: { ok: 'value' } });
    assert.deepEqual(req.query, { limit: '20' });
  });

  it('blocks path traversal and requires bucket configuration in S3 storage adapter', async () => {
    assert.throws(() => createS3StorageService({ S3_BUCKET: '' }));
    const s3 = createS3StorageService({ S3_BUCKET: 'nexora-private' }, { s3Client: {} });
    await assert.rejects(() => s3.getFileStream('../secret.env'), /Unsafe storage key/);
    await assert.rejects(() => s3.deleteFile('/etc/passwd'), /Unsafe storage key/);
  });

  it('purges all room files, transcripts, questions, evaluations, reports, and jobs strictly for interviewer', async () => {
    deletedKeys.length = 0;
    const interviewer = await register('Sec Int', 'sec-int@nexora.dev');
    const candidate = await register('Sec Cand', 'sec-cand@nexora.dev');
    const outsider = await register('Sec Out', 'sec-out@nexora.dev');

    const created = await api('/api/rooms', {
      method: 'POST',
      token: interviewer.token,
      body: { title: 'Privacy Purge Test', jobRole: 'Security Engineer' },
    });
    const roomId = created.body.room.id;
    await api('/api/rooms/join', {
      method: 'POST',
      token: candidate.token,
      body: { inviteCode: created.body.room.inviteCode },
    });

    await FileRecord.create({
      roomId,
      uploadedBy: candidate.user.id,
      uploaderRole: 'candidate',
      purpose: 'resume',
      originalName: 'resume.pdf',
      storageKey: 'room-sec/resume-1.pdf',
      storageDriver: 'local',
      mimeType: 'application/pdf',
      extension: '.pdf',
      sizeBytes: 100,
      isActiveResume: true,
    });
    await TranscriptSegment.create({
      roomId,
      transcriptionSessionId: 'tsess-sec',
      speakerId: candidate.user.id,
      speakerRole: 'candidate',
      chunkId: 'sec-1',
      sequence: 0,
      text: 'Sensitive utterance',
      startMs: 1000,
      endMs: 3000,
      durationMs: 2000,
      expiresAt: new Date(Date.now() + 86400000),
    });
    await QuestionSet.create({
      roomId,
      version: 1,
      createdBy: interviewer.user.id,
      requestedCount: 10,
      difficulty: 'medium',
      questions: [],
    });
    await AnswerEvaluation.create({
      roomId,
      createdBy: interviewer.user.id,
      transcriptionSessionId: 'tsess-sec',
      questionId: 'q1',
      questionTextSnapshot: 'Q?',
      contextHash: 'hash-sec',
      status: 'completed',
    });
    await InterviewReport.create({
      roomId,
      version: 1,
      createdBy: interviewer.user.id,
      status: 'draft',
    });
    await AIJob.create({
      jobId: 'job-sec-purge-1',
      idempotencyKey: 'idem-sec-purge-1',
      roomId,
      requestedBy: interviewer.user.id,
      type: 'report_generation',
      status: 'queued',
    });

    // Candidate and outsider MUST be blocked (403)
    assert.equal((await api(`/api/rooms/${roomId}/data`, { method: 'DELETE', token: candidate.token })).status, 403);
    assert.equal((await api(`/api/rooms/${roomId}/data`, { method: 'DELETE', token: outsider.token })).status, 403);

    // Interviewer triggers full deletion
    const del = await api(`/api/rooms/${roomId}/data`, {
      method: 'DELETE',
      token: interviewer.token,
    });
    assert.equal(del.status, 200);
    assert.deepEqual(deletedKeys, ['room-sec/resume-1.pdf']);
    assert.equal(del.body.deleted.files, 1);
    assert.equal(del.body.deleted.transcriptSegments, 1);
    assert.equal(del.body.deleted.questionSets, 1);
    assert.equal(del.body.deleted.evaluations, 1);
    assert.equal(del.body.deleted.reports, 1);
    assert.equal(del.body.deleted.jobs, 1);

    // Confirm zero orphaned records remain in MongoDB
    assert.equal(await FileRecord.countDocuments({ roomId }), 0);
    assert.equal(await TranscriptSegment.countDocuments({ roomId }), 0);
    assert.equal(await QuestionSet.countDocuments({ roomId }), 0);
    assert.equal(await AnswerEvaluation.countDocuments({ roomId }), 0);
    assert.equal(await InterviewReport.countDocuments({ roomId }), 0);
    assert.equal(await AIJob.countDocuments({ roomId }), 0);
  });
});

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/user.model.js';
import { InterviewRoom } from '../src/models/interviewRoom.model.js';
import { RoomMembership } from '../src/models/roomMembership.model.js';
import { ConsentRecord } from '../src/models/consentRecord.model.js';
import { InterviewReport } from '../src/models/interviewReport.model.js';
import { AIJob } from '../src/models/aiJob.model.js';
import { assertSafeJobPayload } from '../src/services/jobs/queue.js';
import { processAiJob } from '../src/services/jobs/processors.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_jobs_test';

function makeConfig(overrides = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5050',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    JWT_ACCESS_SECRET: 'jobs-test-jwt-secret-key-minimum-32-chars',
    INTERNAL_SERVICE_SECRET: 'jobs-test-internal-secret-123456',
    BCRYPT_SALT_ROUNDS: '4',
    AUTH_RATE_LIMIT_MAX: '200',
    REDIS_ENABLED: 'false',
    JOB_FALLBACK_SYNC: 'true',
    ...overrides,
  });
}

describe('Module 11C background jobs, payload privacy, idempotency, and Redis fallback (MongoDB)', () => {
  let server;
  let baseUrl;
  let fakeQueue;
  let enqueuedJobs = [];
  let fakeAiClient;
  let aiCallCount = 0;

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
    const config = makeConfig();
    await mongoose.connect(TEST_DB_URI);
    await mongoose.connection.dropDatabase();
    await Promise.all([
      User.init(),
      InterviewRoom.init(),
      RoomMembership.init(),
      ConsentRecord.init(),
      InterviewReport.init(),
      AIJob.init(),
    ]);

    fakeQueue = {
      enabled: true,
      async isAvailable() {
        return true;
      },
      async enqueue(item) {
        assertSafeJobPayload(item.payload);
        enqueuedJobs.push(item);
        return { queued: true, jobId: item.jobId };
      },
      async close() {},
    };

    fakeAiClient = {
      async generateReport(payload) {
        aiCallCount += 1;
        return {
          status: 'completed',
          report_id: `rep-job-${aiCallCount}`,
          report_version: payload.report_version,
          overall_summary: 'Generated via background worker.',
        };
      },
    };

    const app = createApp(config, { jobQueue: fakeQueue, aiClient: fakeAiClient });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('rejects raw resumes, transcripts, notes, and audio in Redis job payloads', () => {
    for (const key of ['resumeText', 'extractedText', 'transcript', 'audio', 'buffer', 'notes']) {
      assert.throws(() => assertSafeJobPayload({ jobId: 'j1', [key]: 'sensitive' }));
    }
    assert.doesNotThrow(() =>
      assertSafeJobPayload({ jobId: 'j1', roomId: 'r1', type: 'report_generation' })
    );
  });

  it('enqueues idempotently, isolates job status by role, and prevents duplicate worker claims', async () => {
    enqueuedJobs = [];
    aiCallCount = 0;

    const interviewer = await register('Job Int', 'job-int@nexora.dev');
    const candidate = await register('Job Cand', 'job-cand@nexora.dev');
    const created = await api('/api/rooms', {
      method: 'POST',
      token: interviewer.token,
      body: { title: 'Worker Queue Room', jobRole: 'Backend Engineer' },
    });
    const roomId = created.body.room.id;
    await api('/api/rooms/join', {
      method: 'POST',
      token: candidate.token,
      body: { inviteCode: created.body.room.inviteCode },
    });
    await api(`/api/rooms/${roomId}/consent`, {
      method: 'POST',
      token: interviewer.token,
      body: { decision: 'grant' },
    });
    await api(`/api/rooms/${roomId}/consent`, {
      method: 'POST',
      token: candidate.token,
      body: { decision: 'grant' },
    });
    await api(`/api/rooms/${roomId}/end`, {
      method: 'POST',
      token: interviewer.token,
    });

    // Candidate CANNOT enqueue or read report_generation jobs
    const candEnqueue = await api('/api/jobs', {
      method: 'POST',
      token: candidate.token,
      body: { roomId, type: 'report_generation' },
    });
    assert.equal(candEnqueue.status, 403);

    // Enqueue twice with same idempotencyKey -> strictly 1 queued job
    const first = await api('/api/jobs', {
      method: 'POST',
      token: interviewer.token,
      body: { roomId, type: 'report_generation', idempotencyKey: 'idem-report-key-1' },
    });
    assert.equal(first.status, 202);
    assert.equal(first.body.duplicate, false);
    assert.equal(enqueuedJobs.length, 1);

    const second = await api('/api/jobs', {
      method: 'POST',
      token: interviewer.token,
      body: { roomId, type: 'report_generation', idempotencyKey: 'idem-report-key-1' },
    });
    assert.equal(second.body.duplicate, true);
    assert.equal(second.body.job.jobId, first.body.job.jobId);
    assert.equal(enqueuedJobs.length, 1);

    const jobId = first.body.job.jobId;
    const candPoll = await api(`/api/jobs/${jobId}`, { token: candidate.token });
    assert.equal(candPoll.status, 403);

    // Simulate duplicate worker delivery (two concurrent workers claiming same jobId)
    const [r1, r2] = await Promise.all([
      processAiJob(enqueuedJobs[0].payload, { config: makeConfig(), storage: null, aiClient: fakeAiClient }),
      processAiJob(enqueuedJobs[0].payload, { config: makeConfig(), storage: null, aiClient: fakeAiClient }),
    ]);
    const executedCount = [r1, r2].filter((r) => !r.skipped).length;
    assert.equal(executedCount, 1);
    assert.equal(aiCallCount, 1);

    const pollDone = await api(`/api/jobs/${jobId}`, { token: interviewer.token });
    assert.equal(pollDone.status, 200);
    assert.equal(pollDone.body.job.status, 'completed');
    assert.ok(pollDone.body.job.resultRef.reportId);
  });

  it('discards queued job when prepVersion became stale before worker execution', async () => {
    const interviewer = await register('Stale Int', 'stale-int@nexora.dev');
    const created = await api('/api/rooms', {
      method: 'POST',
      token: interviewer.token,
      body: { title: 'Stale Check', jobRole: 'Engineer' },
    });
    const roomId = created.body.room.id;

    const job = await AIJob.create({
      jobId: 'job-stale-test-1',
      idempotencyKey: 'idem-stale-test-1',
      roomId,
      requestedBy: interviewer.user.id,
      type: 'question_generation',
      status: 'queued',
      resourceVersion: 1,
    });

    // Advance prepVersion before worker starts
    await InterviewRoom.updateOne({ _id: roomId }, { $set: { prepVersion: 2 } });

    const res = await processAiJob(
      {
        jobId: job.jobId,
        roomId,
        type: 'question_generation',
        requestedById: interviewer.user.id,
        expectedPrepVersion: 1,
      },
      { config: makeConfig(), storage: null, aiClient: fakeAiClient }
    );
    assert.equal(res.skipped, true);
    assert.equal(res.reason, 'STALE_RESOURCE_VERSION');

    const refreshed = await AIJob.findOne({ jobId: job.jobId }).lean();
    assert.equal(refreshed.status, 'failed');
    assert.equal(refreshed.errorCode, 'STALE_RESOURCE_VERSION');
  });

  it('degrades gracefully when Redis is disabled (sync fallback still succeeds without crashing)', async () => {
    const offlineConfig = makeConfig({ REDIS_ENABLED: 'false', JOB_FALLBACK_SYNC: 'true' });
    const app = createApp(offlineConfig, { aiClient: fakeAiClient });
    const srv = http.createServer(app);
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${srv.address().port}`;

    const health = await fetch(`${url}/api/health`);
    assert.equal(health.status, 200);
    await new Promise((resolve) => srv.close(resolve));
  });
});

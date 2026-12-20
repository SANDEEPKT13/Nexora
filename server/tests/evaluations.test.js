import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { io as ioClient } from 'socket.io-client';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createSocketServer } from '../src/sockets/index.js';
import { User } from '../src/models/user.model.js';
import { InterviewRoom } from '../src/models/interviewRoom.model.js';
import { RoomMembership } from '../src/models/roomMembership.model.js';
import { QuestionSet } from '../src/models/questionSet.model.js';
import { ConsentRecord } from '../src/models/consentRecord.model.js';
import { TranscriptSegment } from '../src/models/transcriptSegment.model.js';
import { AnswerEvaluation } from '../src/models/answerEvaluation.model.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_evaluations_test';

function makeTestConfig() {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5050',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    JWT_ACCESS_SECRET: 'test-jwt-secret-key-at-least-32-chars-long',
    INTERNAL_SERVICE_SECRET: 'test-internal-service-secret-123456',
    BCRYPT_SALT_ROUNDS: '4',
    AUTH_RATE_LIMIT_MAX: '200',
    MAX_CONCURRENT_EVAL_PER_ROOM: '1',
    EVAL_MAX_CONTEXT_SEGMENTS: '24',
  });
}

async function waitForSocketEvent(socket, eventName, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event: ${eventName}`));
    }, timeoutMs);
    socket.once(eventName, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe('live answer evaluation, consent gating, RBAC, and revocation races (MongoDB)', () => {
  let server;
  let io;
  let baseUrl;
  let mockEvaluateImpl;
  let evalCallCount = 0;

  async function api(path, { method = 'GET', token, body } = {}) {
    const headers = {
      Origin: 'http://localhost:5173',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json };
  }

  async function register(name, email) {
    const { status, body } = await api('/api/auth/register', {
      method: 'POST',
      body: { name, email, password: 'StrongPassword123!' },
    });
    assert.equal(status, 201);
    return { token: body.accessToken, user: body.user };
  }

  async function connectSocket(token, roomId) {
    const socket = ioClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      autoConnect: true,
    });
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    await new Promise((resolve, reject) => {
      socket.emit('room:join', { roomId }, (ack) => {
        if (ack?.ok) resolve(ack);
        else reject(new Error(ack?.error?.message || 'room:join failed'));
      });
    });
    return socket;
  }

  async function setupActiveRoom() {
    const interviewer = await register('Interviewer', `int-${Date.now()}-${Math.random()}@nexora.dev`);
    const candidate = await register('Candidate', `cand-${Date.now()}-${Math.random()}@nexora.dev`);
    const outsider = await register('Outsider', `out-${Date.now()}-${Math.random()}@nexora.dev`);

    const created = await api('/api/rooms', {
      method: 'POST',
      token: interviewer.token,
      body: { title: 'System Design Screen', jobRole: 'Senior Backend Engineer' },
    });
    const roomId = created.body.room.id;
    const inviteCode = created.body.room.inviteCode;

    await api('/api/rooms/join', {
      method: 'POST',
      token: candidate.token,
      body: { inviteCode },
    });

    await QuestionSet.create({
      roomId,
      version: 1,
      createdBy: interviewer.user.id,
      prepVersion: 1,
      status: 'completed',
      requestedCount: 10,
      difficulty: 'medium',
      questions: [
        {
          id: 'q-eval-1',
          questionText: 'How do you prevent race conditions when joining a single-seat room?',
          category: 'technical',
          difficulty: 'medium',
          relevantReference: 'Backend concurrency',
          rationale: 'Verify atomicity.',
          expectedAnswerPoints: ['Atomic conditional update', 'Unique role index'],
          evaluationRubric: 'Check atomic state transition.',
          followUpQuestions: [],
          status: 'pending',
          order: 0,
        },
      ],
    });

    const seg = await TranscriptSegment.create({
      roomId,
      transcriptionSessionId: 'tsess-seed',
      speakerId: candidate.user.id,
      speakerName: candidate.user.name,
      speakerRole: 'candidate',
      chunkId: 'chunk-1',
      sequence: 0,
      text: 'I would use an atomic findOneAndUpdate checking candidateId is null plus a unique role index.',
      startMs: 5000,
      endMs: 12000,
      durationMs: 7000,
      status: 'completed',
      expiresAt: new Date(Date.now() + 86400000),
    });

    return { interviewer, candidate, outsider, roomId, segmentId: String(seg._id) };
  }

  before(async () => {
    const config = makeTestConfig();
    await mongoose.connect(TEST_DB_URI);
    await mongoose.connection.dropDatabase();
    await Promise.all([
      User.init(),
      InterviewRoom.init(),
      RoomMembership.init(),
      QuestionSet.init(),
      ConsentRecord.init(),
      TranscriptSegment.init(),
      AnswerEvaluation.init(),
    ]);

    const fakeAiClient = {
      async evaluateAnswer(payload, opts) {
        evalCallCount += 1;
        return mockEvaluateImpl(payload, opts);
      },
    };

    const app = createApp(config, { aiClient: fakeAiClient });
    server = http.createServer(app);
    io = createSocketServer(server, config);
    app.locals.io = io;

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (io) await new Promise((resolve) => io.close(resolve));
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('requires active dual consent and isolates evaluation REST + Socket.io strictly to interviewer', async () => {
    evalCallCount = 0;
    const { interviewer, candidate, outsider, roomId, segmentId } = await setupActiveRoom();

    mockEvaluateImpl = async (payload) => ({
      status: 'completed',
      evaluation_id: 'eval-ai-1',
      question_id: payload.question.question_id,
      relevant_segment_ids: payload.answer_segments.map((s) => s.segment_id),
      answer_summary: 'Candidate proposed atomic conditional update and unique index.',
      assessment_status: 'correct',
      technical_score: 9,
      completeness_score: 8.5,
      correct_concepts: ['atomic findOneAndUpdate', 'unique index'],
      missing_concepts: [],
      misconceptions: [],
      supporting_excerpts: [
        {
          segment_id: segmentId,
          quote: 'atomic findOneAndUpdate checking candidateId is null',
          start_ms: 5000,
        },
      ],
      interviewer_feedback: 'Strong answer grounded in MongoDB atomicity.',
      follow_up_questions: [
        { text: 'How would you handle duplicate retries?', rationale: 'Probe idempotency.', focus: 'deepen' },
        { text: 'Which status code should the loser get?', rationale: 'Check API design.', focus: 'probe' },
      ],
      limitations: [],
      updated_interview_summary: '- Q: race conditions | correct',
      model_used: 'llama-3.1-8b-instant',
      prompt_version: 'eval-v1.0.0',
      rubric_version: 'qs-v1',
      execution_time_ms: 340,
      token_usage: { input_tokens: 150, output_tokens: 80, total_tokens: 230 },
      attempts: 1,
      warnings: [],
    });

    // 1. Blocked before dual consent
    const noConsent = await api(`/api/rooms/${roomId}/evaluations`, {
      method: 'POST',
      token: interviewer.token,
      body: { questionId: 'q-eval-1', segmentIds: [segmentId] },
    });
    assert.equal(noConsent.status, 403);
    assert.equal(noConsent.body.error.code, 'CONSENT_REQUIRED');

    // Grant both participants' consent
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

    // 2. Candidate and outsider MUST receive 403
    const candPost = await api(`/api/rooms/${roomId}/evaluations`, {
      method: 'POST',
      token: candidate.token,
      body: { questionId: 'q-eval-1' },
    });
    assert.equal(candPost.status, 403);
    assert.equal(candPost.body.error.code, 'INTERVIEWER_ONLY');

    const candGet = await api(`/api/rooms/${roomId}/evaluations`, { token: candidate.token });
    assert.equal(candGet.status, 403);
    const outGet = await api(`/api/rooms/${roomId}/evaluations`, { token: outsider.token });
    assert.equal(outGet.status, 403);

    // 3. Socket.io isolation: candidate must NEVER receive ai:evaluation-ready
    const intSock = await connectSocket(interviewer.token, roomId);
    const candSock = await connectSocket(candidate.token, roomId);
    let candSawEval = false;
    candSock.on('ai:evaluation-ready', () => { candSawEval = true; });
    candSock.on('ai:evaluation-status', () => { candSawEval = true; });

    const readyPromise = waitForSocketEvent(intSock, 'ai:evaluation-ready');
    const createdEval = await api(`/api/rooms/${roomId}/evaluations`, {
      method: 'POST',
      token: interviewer.token,
      body: { questionId: 'q-eval-1', segmentIds: [segmentId] },
    });
    assert.equal(createdEval.status, 200);
    assert.equal(createdEval.body.cached, false);
    assert.equal(createdEval.body.evaluation.assessmentStatus, 'correct');
    assert.equal(createdEval.body.evaluation.technicalScore, 9);
    assert.equal(evalCallCount, 1);

    const readyEvent = await readyPromise;
    assert.equal(readyEvent.evaluation.id, createdEval.body.evaluation.id);

    // Give candidate socket time to confirm zero leak
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(candSawEval, false);

    // 4. Cache reuse when question, rubric, consent session & transcript are unchanged
    const cachedEval = await api(`/api/rooms/${roomId}/evaluations`, {
      method: 'POST',
      token: interviewer.token,
      body: { questionId: 'q-eval-1', segmentIds: [segmentId] },
    });
    assert.equal(cachedEval.status, 200);
    assert.equal(cachedEval.body.cached, true);
    assert.equal(evalCallCount, 1);

    // 5. Interviewer override preserves immutable original AI assessment
    const evalId = createdEval.body.evaluation.id;
    const overrideRes = await api(`/api/rooms/${roomId}/evaluations/${evalId}/override`, {
      method: 'PATCH',
      token: interviewer.token,
      body: {
        status: 'partially_correct',
        technicalScore: 7,
        notes: 'Solid intuition, though skipped 409 response contract.',
      },
    });
    assert.equal(overrideRes.status, 200);
    assert.equal(overrideRes.body.evaluation.assessmentStatus, 'correct');
    assert.equal(overrideRes.body.evaluation.technicalScore, 9);
    assert.equal(overrideRes.body.evaluation.interviewerOverride.status, 'partially_correct');
    assert.equal(overrideRes.body.evaluation.interviewerOverride.technicalScore, 7);

    // 6. Follow-up status toggle
    const fuId = createdEval.body.evaluation.followUpItems[0].id;
    const fuRes = await api(
      `/api/rooms/${roomId}/evaluations/${evalId}/follow-ups/${fuId}`,
      {
        method: 'PATCH',
        token: interviewer.token,
        body: { status: 'asked' },
      }
    );
    assert.equal(fuRes.status, 200);
    assert.equal(fuRes.body.evaluation.followUpItems[0].status, 'asked');

    intSock.disconnect();
    candSock.disconnect();
  });

  it('prevents overlapping concurrent evaluations with 409 and discards late results on consent revocation', async () => {
    const { interviewer, candidate, roomId, segmentId } = await setupActiveRoom();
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

    let resolveAi;
    mockEvaluateImpl = async () =>
      new Promise((resolve) => {
        resolveAi = resolve;
      });

    const firstPromise = api(`/api/rooms/${roomId}/evaluations`, {
      method: 'POST',
      token: interviewer.token,
      body: { questionId: 'q-eval-1', segmentIds: [segmentId], forceRefresh: true },
    });

    // Wait briefly so the first request holds the evaluation concurrency slot.
    await new Promise((r) => setTimeout(r, 80));

    const overlapping = await api(`/api/rooms/${roomId}/evaluations`, {
      method: 'POST',
      token: interviewer.token,
      body: { questionId: 'q-eval-1', segmentIds: [segmentId], forceRefresh: true },
    });
    assert.equal(overlapping.status, 409);
    assert.equal(overlapping.body.error.code, 'EVALUATION_IN_PROGRESS');

    // Candidate revokes consent mid-flight!
    await api(`/api/rooms/${roomId}/consent`, {
      method: 'POST',
      token: candidate.token,
      body: { decision: 'revoke' },
    });

    // Now the stale AI response finally resolves — backend MUST discard it.
    resolveAi({
      status: 'completed',
      evaluation_id: 'eval-stale',
      question_id: 'q-eval-1',
      assessment_status: 'correct',
      technical_score: 10,
      completeness_score: 10,
      follow_up_questions: [],
    });

    const firstRes = await firstPromise;
    assert.equal(firstRes.status, 202);
    assert.equal(firstRes.body.discarded, true);
    assert.equal(firstRes.body.evaluation, null);

    const savedCount = await AnswerEvaluation.countDocuments({ roomId });
    assert.equal(savedCount, 0);
  });
});

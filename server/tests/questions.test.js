import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { io as createClient } from 'socket.io-client';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createSocketServer } from '../src/sockets/index.js';
import { createLocalStorageService } from '../src/services/storage/localStorage.js';
import { AppError } from '../src/utils/AppError.js';
import { User } from '../src/models/user.model.js';
import { RefreshToken } from '../src/models/refreshToken.model.js';
import { InterviewRoom } from '../src/models/interviewRoom.model.js';
import { RoomMembership } from '../src/models/roomMembership.model.js';
import { FileRecord } from '../src/models/file.model.js';
import { QuestionSet } from '../src/models/questionSet.model.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_questions_test';

function makeMockQuestions(count = 10) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `q-mock-${idx + 1}`,
    question_text: `Mock interview question #${idx + 1} tailored to the target role?`,
    category: idx % 4 === 0 ? 'technical' : idx % 4 === 1 ? 'problem-solving' : idx % 4 === 2 ? 'project-based' : 'behavioral',
    difficulty: idx % 3 === 0 ? 'easy' : idx % 3 === 1 ? 'medium' : 'hard',
    relevant_reference: `Skill ${idx + 1}`,
    rationale: `Assesses core capability ${idx + 1}.`,
    expected_answer_points: [`Point A for ${idx + 1}`, `Point B for ${idx + 1}`],
    evaluation_rubric: `Evaluates depth, trade-offs, and clarity on topic ${idx + 1}.`,
    follow_up_questions: [`Follow-up question for ${idx + 1}?`],
    status: 'pending',
  }));
}

function makeConfig(uploadDir) {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5075',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    AI_SERVICE_BASE_URL: 'http://127.0.0.1:8000',
    INTERNAL_SERVICE_SECRET: 'questions-test-internal-secret-123456',
    LOG_LEVEL: 'error',
    JWT_ACCESS_SECRET: 'questions-test-jwt-secret-key-minimum-32-characters',
    JWT_ACCESS_EXPIRES_IN: '15m',
    REFRESH_TOKEN_EXPIRES_DAYS: '7',
    COOKIE_SECURE: 'false',
    COOKIE_SAME_SITE: 'lax',
    BCRYPT_SALT_ROUNDS: '4',
    AUTH_RATE_LIMIT_MAX: '100',
    AUTH_RATE_LIMIT_WINDOW_MS: '60000',
    STORAGE_DRIVER: 'local',
    LOCAL_UPLOAD_DIR: uploadDir,
    MAX_UPLOAD_SIZE_MB: '2',
  });
}

async function apiJson(server, reqPath, { method = 'GET', body, token } = {}) {
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}${reqPath}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

async function registerUser(server, label) {
  const res = await apiJson(server, '/api/auth/register', {
    method: 'POST',
    body: {
      name: label,
      email: `${label.toLowerCase()}@example.com`,
      password: 'TestPassword123!',
    },
  });
  return { user: res.body.user, token: res.body.accessToken };
}

function connectSocket(port, token) {
  return new Promise((resolve, reject) => {
    const sock = createClient(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      auth: { token },
      reconnection: false,
    });
    sock.once('connect', () => resolve(sock));
    sock.once('connect_error', reject);
  });
}

describe('personalized question generation, permission gate, and RBAC (MongoDB)', () => {
  let tmpUploadDir;
  let httpServer;
  let io;
  let port;
  let mockGenHandler;
  const openSockets = [];

  const mockAiClient = {
    async parseResumePdf() {
      return { status: 'completed', extracted_text: 'Sample', page_count: 1, char_count: 6 };
    },
    async generateQuestions(payload) {
      return mockGenHandler(payload);
    },
    async checkReadiness() {
      return { status: 'ready' };
    },
  };

  before(async () => {
    tmpUploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexora-qgen-'));
    const storage = createLocalStorageService(tmpUploadDir);
    const config = makeConfig(tmpUploadDir);
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    const app = createApp(config, { storage, aiClient: mockAiClient });
    httpServer = http.createServer(app);
    io = createSocketServer(httpServer, config);
    app.locals.io = io;
    await new Promise((resolve) => httpServer.listen(0, resolve));
    port = httpServer.address().port;
  });

  beforeEach(async () => {
    while (openSockets.length > 0) openSockets.pop().disconnect();
    mockGenHandler = async (payload) => ({
      status: 'completed',
      questions: makeMockQuestions(payload.requested_count),
      candidate_analysis: { summary: 'Strong fit' },
      job_analysis: { role_summary: payload.job_role },
      model_used: 'mock-strong-model',
      prompt_version: 'qgen-v1.0.0',
      execution_time_ms: 420,
      token_usage: { input_tokens: 500, output_tokens: 800, total_tokens: 1300 },
      attempts: 1,
      warnings: [],
    });
    await Promise.all([
      User.deleteMany({}),
      RefreshToken.deleteMany({}),
      InterviewRoom.deleteMany({}),
      RoomMembership.deleteMany({}),
      FileRecord.deleteMany({}),
      QuestionSet.deleteMany({}),
    ]);
  });

  after(async () => {
    while (openSockets.length > 0) openSockets.pop().disconnect();
    if (io) io.close();
    if (httpServer) httpServer.close();
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.connection.close();
    }
    await fs.rm(tmpUploadDir, { recursive: true, force: true });
  });

  it('requires explicit candidate permission and isolates questions strictly to interviewer', async () => {
    const host = await registerUser(httpServer, 'QHost');
    const cand = await registerUser(httpServer, 'QCand');

    const room = (
      await apiJson(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'Copilot Room', jobRole: 'Senior Engineer' },
      })
    ).body.room;
    await apiJson(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: cand.token,
      body: { inviteCode: room.inviteCode },
    });

    // Interviewer cannot grant candidate permission
    const hostPermAttempt = await apiJson(httpServer, `/api/rooms/${room.id}/ai-permission`, {
      method: 'POST',
      token: host.token,
      body: { decision: 'grant' },
    });
    assert.equal(hostPermAttempt.status, 403);
    assert.equal(hostPermAttempt.body.error.code, 'CANDIDATE_ONLY');

    // Generation blocked before permission granted
    const blockedGen = await apiJson(httpServer, `/api/rooms/${room.id}/questions/generate`, {
      method: 'POST',
      token: host.token,
      body: { requestedCount: 10, difficulty: 'medium' },
    });
    assert.equal(blockedGen.status, 403);
    assert.equal(blockedGen.body.error.code, 'CANDIDATE_PERMISSION_REQUIRED');

    // Connect both sockets to verify channel isolation
    const hostSock = await connectSocket(port, host.token);
    const candSock = await connectSocket(port, cand.token);
    openSockets.push(hostSock, candSock);
    await new Promise((r) => hostSock.emit('room:join', { roomId: room.id }, r));
    await new Promise((r) => candSock.emit('room:join', { roomId: room.id }, r));

    let candLeakedQuestions = false;
    candSock.on('ai:questions-ready', () => {
      candLeakedQuestions = true;
    });
    candSock.on('ai:questions-stale', () => {
      candLeakedQuestions = true;
    });

    const hostReadyEvents = [];
    hostSock.on('ai:questions-ready', (e) => hostReadyEvents.push(e));

    // Candidate grants permission
    const grant = await apiJson(httpServer, `/api/rooms/${room.id}/ai-permission`, {
      method: 'POST',
      token: cand.token,
      body: { decision: 'grant' },
    });
    assert.equal(grant.status, 200);
    assert.equal(grant.body.aiQuestionPermission.status, 'granted');

    // Interviewer generates 10 questions
    const gen = await apiJson(httpServer, `/api/rooms/${room.id}/questions/generate`, {
      method: 'POST',
      token: host.token,
      body: { requestedCount: 10, difficulty: 'hard' },
    });
    assert.equal(gen.status, 200);
    assert.equal(gen.body.questionSet.version, 1);
    assert.equal(gen.body.questionSet.status, 'completed');
    assert.equal(gen.body.questionSet.questions.length, 10);
    assert.equal(gen.body.questionSet.promptVersion, 'qgen-v1.0.0');
    assert.equal(gen.body.questionSet.tokenUsage.totalTokens, 1300);

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(hostReadyEvents.length, 1);
    assert.equal(candLeakedQuestions, false);

    // Candidate blocked from every interviewer question endpoint
    const candGet = await apiJson(httpServer, `/api/rooms/${room.id}/questions`, {
      token: cand.token,
    });
    const candGen = await apiJson(httpServer, `/api/rooms/${room.id}/questions/generate`, {
      method: 'POST',
      token: cand.token,
      body: { requestedCount: 10, difficulty: 'easy' },
    });
    assert.equal(candGet.status, 403);
    assert.equal(candGen.status, 403);

    // Question management: edit, asked status, reorder, delete
    const firstQId = gen.body.questionSet.questions[0].id;
    const secondQId = gen.body.questionSet.questions[1].id;

    const edited = await apiJson(
      httpServer,
      `/api/rooms/${room.id}/questions/${firstQId}`,
      {
        method: 'PATCH',
        token: host.token,
        body: { status: 'asked', rationale: 'Updated interviewer focus note.' },
      }
    );
    assert.equal(edited.status, 200);
    assert.equal(edited.body.questionSet.questions[0].status, 'asked');

    const reordered = await apiJson(httpServer, `/api/rooms/${room.id}/questions/reorder`, {
      method: 'PATCH',
      token: host.token,
      body: { orderedIds: [secondQId, firstQId] },
    });
    assert.equal(reordered.status, 200);
    assert.equal(reordered.body.questionSet.questions[0].id, secondQId);

    const deleted = await apiJson(
      httpServer,
      `/api/rooms/${room.id}/questions/${secondQId}`,
      { method: 'DELETE', token: host.token }
    );
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.questionSet.questions.length, 9);

    // Changing preparation context invalidates existing question set as stale
    const stalePromise = new Promise((resolve) =>
      hostSock.once('ai:questions-stale', resolve)
    );
    await apiJson(httpServer, `/api/rooms/${room.id}/preparation`, {
      method: 'PATCH',
      token: host.token,
      body: { jobDescription: 'Updated JD adding distributed tracing.' },
    });
    await stalePromise;
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(candLeakedQuestions, false);

    const latest = await apiJson(httpServer, `/api/rooms/${room.id}/questions`, {
      token: host.token,
    });
    assert.equal(latest.body.questionSet.isStale, true);

    // Revoking candidate permission blocks subsequent regeneration
    await apiJson(httpServer, `/api/rooms/${room.id}/ai-permission`, {
      method: 'POST',
      token: cand.token,
      body: { decision: 'revoke' },
    });
    const afterRevoke = await apiJson(httpServer, `/api/rooms/${room.id}/questions/generate`, {
      method: 'POST',
      token: host.token,
      body: { requestedCount: 10, difficulty: 'mixed' },
    });
    assert.equal(afterRevoke.status, 403);
    assert.equal(afterRevoke.body.error.code, 'CANDIDATE_PERMISSION_REQUIRED');
  });

  it('prevents concurrent duplicate generation and handles AI service failure gracefully', async () => {
    const host = await registerUser(httpServer, 'QRaceHost');
    const cand = await registerUser(httpServer, 'QRaceCand');

    const room = (
      await apiJson(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'Race Q Room', jobRole: 'SRE' },
      })
    ).body.room;
    await apiJson(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: cand.token,
      body: { inviteCode: room.inviteCode },
    });
    await apiJson(httpServer, `/api/rooms/${room.id}/ai-permission`, {
      method: 'POST',
      token: cand.token,
      body: { decision: 'grant' },
    });

    let release;
    const started = new Promise((r) => {
      mockGenHandler = () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              status: 'completed',
              questions: makeMockQuestions(10),
              model_used: 'mock',
              prompt_version: 'qgen-v1.0.0',
              execution_time_ms: 100,
              token_usage: {},
            });
          r();
        });
    });

    const p1 = apiJson(httpServer, `/api/rooms/${room.id}/questions/generate`, {
      method: 'POST',
      token: host.token,
      body: { requestedCount: 10, difficulty: 'mixed' },
    });
    await started;

    const dup = await apiJson(httpServer, `/api/rooms/${room.id}/questions/generate`, {
      method: 'POST',
      token: host.token,
      body: { requestedCount: 10, difficulty: 'mixed' },
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'GENERATION_IN_PROGRESS');

    release();
    const r1 = await p1;
    assert.equal(r1.status, 200);
    assert.equal(r1.body.questionSet.version, 1);

    // Regeneration on AI service failure archives v2 as failed without breaking room
    mockGenHandler = async () => {
      throw new AppError(503, 'AI_SERVICE_UNAVAILABLE', 'AI service unavailable.');
    };
    const failRes = await apiJson(httpServer, `/api/rooms/${room.id}/questions/generate`, {
      method: 'POST',
      token: host.token,
      body: { requestedCount: 12, difficulty: 'hard' },
    });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.body.questionSet.version, 2);
    assert.equal(failRes.body.questionSet.status, 'failed');
    assert.equal(failRes.body.questionSet.errorCode, 'AI_SERVICE_UNAVAILABLE');
  });
});

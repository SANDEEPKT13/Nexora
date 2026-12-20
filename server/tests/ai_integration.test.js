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
import { createAiClient } from '../src/services/aiClient/index.js';
import { AppError } from '../src/utils/AppError.js';
import { User } from '../src/models/user.model.js';
import { RefreshToken } from '../src/models/refreshToken.model.js';
import { InterviewRoom } from '../src/models/interviewRoom.model.js';
import { RoomMembership } from '../src/models/roomMembership.model.js';
import { FileRecord } from '../src/models/file.model.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_ai_integration_test';
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

function makeConfig(uploadDir, overrides = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5070',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    AI_SERVICE_BASE_URL: 'http://127.0.0.1:8000',
    INTERNAL_SERVICE_SECRET: 'test-internal-service-secret-123456',
    AI_SERVICE_TIMEOUT_MS: '5000',
    AI_SERVICE_MAX_RETRIES: '0',
    LOG_LEVEL: 'error',
    JWT_ACCESS_SECRET: 'ai-int-test-jwt-secret-key-minimum-32-characters',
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
    ...overrides,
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

async function uploadResume(server, roomId, token, name = 'resume.pdf') {
  const { port } = server.address();
  const form = new FormData();
  form.append('file', new Blob([VALID_PDF], { type: 'application/pdf' }), name);
  const res = await fetch(`http://127.0.0.1:${port}/api/rooms/${roomId}/resume`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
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

describe('AI service gateway and resume parsing integration (mocked AI client)', () => {
  let tmpUploadDir;
  let storage;
  let httpServer;
  let io;
  let port;
  let mockParseHandler;
  const openSockets = [];

  const mockAiClient = {
    async parseResumePdf(args) {
      return mockParseHandler(args);
    },
    async checkReadiness() {
      return { status: 'ready' };
    },
  };

  before(async () => {
    tmpUploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexora-ai-int-'));
    storage = createLocalStorageService(tmpUploadDir);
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
    mockParseHandler = async () => ({
      status: 'completed',
      extracted_text: '--- Page 1 ---\nJane Doe\nFull-Stack Engineer',
      page_count: 1,
      char_count: 42,
      truncated: false,
      warnings: [],
    });
    await Promise.all([
      User.deleteMany({}),
      RefreshToken.deleteMany({}),
      InterviewRoom.deleteMany({}),
      RoomMembership.deleteMany({}),
      FileRecord.deleteMany({}),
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

  it('parses resume, hides extractedText from Socket.io broadcasts, and restricts preview to members', async () => {
    const host = await registerUser(httpServer, 'AiHost');
    const cand = await registerUser(httpServer, 'AiCand');
    const eve = await registerUser(httpServer, 'AiEve');

    const room = (
      await apiJson(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'Parse Test Room', jobRole: 'Full-Stack' },
      })
    ).body.room;
    await apiJson(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: cand.token,
      body: { inviteCode: room.inviteCode },
    });

    await uploadResume(httpServer, room.id, cand.token, 'jane-resume.pdf');

    const hostSock = await connectSocket(port, host.token);
    openSockets.push(hostSock);
    await new Promise((r) => hostSock.emit('room:join', { roomId: room.id }, r));

    const socketUpdates = [];
    hostSock.on('file:resume-updated', (evt) => socketUpdates.push(evt));

    const parsed = await apiJson(httpServer, `/api/rooms/${room.id}/resume/parse`, {
      method: 'POST',
      token: host.token,
    });
    assert.equal(parsed.status, 200);
    assert.equal(parsed.body.stale, false);
    assert.equal(parsed.body.activeResume.resumeParsing.status, 'completed');
    assert.equal('extractedText' in parsed.body.activeResume.resumeParsing, false);

    await new Promise((r) => setTimeout(r, 80));
    assert.ok(socketUpdates.length >= 1);
    for (const evt of socketUpdates) {
      assert.equal(JSON.stringify(evt).includes('Jane Doe'), false);
    }

    // Outsider denied on parse and preview
    const evePreview = await apiJson(httpServer, `/api/rooms/${room.id}/resume/extracted`, {
      token: eve.token,
    });
    assert.equal(evePreview.status, 403);

    // Authorized member retrieves extracted text
    const preview = await apiJson(httpServer, `/api/rooms/${room.id}/resume/extracted`, {
      token: host.token,
    });
    assert.equal(preview.status, 200);
    assert.match(preview.body.extractedText, /Jane Doe/);
  });

  it('prevents duplicate concurrent parses and discards stale results if resume is replaced', async () => {
    const host = await registerUser(httpServer, 'StaleHost');
    const cand = await registerUser(httpServer, 'StaleCand');

    const room = (
      await apiJson(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'Race Parse Room', jobRole: 'Backend' },
      })
    ).body.room;
    await apiJson(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: cand.token,
      body: { inviteCode: room.inviteCode },
    });

    await uploadResume(httpServer, room.id, cand.token, 'v1.pdf');

    let releaseParse;
    const parseStarted = new Promise((r) => {
      mockParseHandler = () =>
        new Promise((resolve) => {
          releaseParse = () =>
            resolve({
              status: 'completed',
              extracted_text: 'STALE V1 TEXT',
              page_count: 1,
              char_count: 13,
              warnings: [],
            });
          r();
        });
    });

    const firstPromise = apiJson(httpServer, `/api/rooms/${room.id}/resume/parse`, {
      method: 'POST',
      token: host.token,
    });
    await parseStarted;

    // Duplicate concurrent parse must be rejected with 409
    const duplicate = await apiJson(httpServer, `/api/rooms/${room.id}/resume/parse`, {
      method: 'POST',
      token: host.token,
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.code, 'PARSE_IN_PROGRESS');

    // Replace resume while v1 parse is still in flight
    const v2Upload = await uploadResume(httpServer, room.id, cand.token, 'v2.pdf');
    assert.equal(v2Upload.status, 201);

    releaseParse();
    const firstResult = await firstPromise;
    assert.equal(firstResult.status, 200);
    assert.equal(firstResult.body.stale, true);

    // Active v2 resume remains clean/pending (never contaminated by stale v1 result)
    const files = await apiJson(httpServer, `/api/rooms/${room.id}/files`, {
      token: host.token,
    });
    assert.equal(files.body.activeResume.originalName, 'v2.pdf');
    assert.equal(files.body.activeResume.resumeParsing.status, 'pending');
  });

  it('handles scanned PDFs and AI service downtime gracefully without breaking rooms', async () => {
    const host = await registerUser(httpServer, 'DownHost');
    const cand = await registerUser(httpServer, 'DownCand');

    const room = (
      await apiJson(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'Resilience Room', jobRole: 'SRE' },
      })
    ).body.room;
    await apiJson(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: cand.token,
      body: { inviteCode: room.inviteCode },
    });

    await uploadResume(httpServer, room.id, cand.token, 'scan.pdf');

    mockParseHandler = async () => ({
      status: 'failed',
      error_code: 'SCANNED_PDF',
      error_message: 'OCR is not supported yet.',
      warnings: ['Export a text-based PDF.'],
    });
    const scanRes = await apiJson(httpServer, `/api/rooms/${room.id}/resume/parse`, {
      method: 'POST',
      token: host.token,
    });
    assert.equal(scanRes.status, 200);
    assert.equal(scanRes.body.activeResume.resumeParsing.status, 'failed');
    assert.equal(scanRes.body.activeResume.resumeParsing.errorCode, 'SCANNED_PDF');

    mockParseHandler = async () => {
      throw new AppError(503, 'AI_SERVICE_UNAVAILABLE', 'AI service is down.');
    };
    const downRes = await apiJson(httpServer, `/api/rooms/${room.id}/resume/parse`, {
      method: 'POST',
      token: host.token,
    });
    assert.equal(downRes.status, 200);
    assert.equal(downRes.body.activeResume.resumeParsing.errorCode, 'AI_SERVICE_UNAVAILABLE');

    // Room stays active and normal operations continue
    const roomCheck = await apiJson(httpServer, `/api/rooms/${room.id}`, { token: host.token });
    assert.equal(roomCheck.status, 200);
    assert.equal(roomCheck.body.room.status, 'active');
  });

  it('aiClient sends X-Internal-Service-Token header and maps auth failures cleanly', async () => {
    let seenToken = null;
    const stub = http.createServer((req, res) => {
      seenToken = req.headers['x-internal-service-token'];
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Bad token' } }));
    });
    await new Promise((r) => stub.listen(0, r));
    try {
      const client = createAiClient(
        makeConfig(tmpUploadDir, {
          AI_SERVICE_BASE_URL: `http://127.0.0.1:${stub.address().port}`,
        })
      );
      await assert.rejects(
        () => client.checkReadiness(),
        (err) => err.code === 'AI_SERVICE_AUTH_FAILED'
      );
      assert.equal(seenToken, 'test-internal-service-secret-123456');
    } finally {
      stub.close();
    }
  });
});

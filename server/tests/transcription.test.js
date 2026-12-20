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
import { User } from '../src/models/user.model.js';
import { RefreshToken } from '../src/models/refreshToken.model.js';
import { InterviewRoom } from '../src/models/interviewRoom.model.js';
import { RoomMembership } from '../src/models/roomMembership.model.js';
import { ConsentRecord } from '../src/models/consentRecord.model.js';
import { TranscriptSegment } from '../src/models/transcriptSegment.model.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_transcription_test';
const FAKE_AUDIO = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04]);

function makeConfig(uploadDir) {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5080',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    AI_SERVICE_BASE_URL: 'http://127.0.0.1:8000',
    INTERNAL_SERVICE_SECRET: 'stt-node-test-internal-secret-123456',
    LOG_LEVEL: 'error',
    JWT_ACCESS_SECRET: 'stt-node-test-jwt-secret-key-minimum-32-characters',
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
    CONSENT_POLICY_VERSION: 'consent-v1.0',
    TRANSCRIPT_RETENTION_DAYS: '30',
    MAX_AUDIO_CHUNK_MB: '2',
    MAX_AUDIO_CHUNK_DURATION_MS: '15000',
    MAX_CONCURRENT_STT_PER_ROOM: '2',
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

async function uploadChunk(server, roomId, token, meta) {
  const { port } = server.address();
  const form = new FormData();
  form.append('audio', new Blob([FAKE_AUDIO], { type: 'audio/webm' }), 'chunk.webm');
  for (const [k, v] of Object.entries(meta)) {
    form.append(k, String(v));
  }
  const res = await fetch(`http://127.0.0.1:${port}/api/rooms/${roomId}/transcript/chunks`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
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

describe('dual consent, chunked STT, deduplication, and revocation races (MongoDB)', () => {
  let tmpUploadDir;
  let httpServer;
  let io;
  let port;
  let sttCalls;
  let mockSttHandler;
  const openSockets = [];

  const mockAiClient = {
    async transcribeAudioChunk(args) {
      sttCalls += 1;
      return mockSttHandler(args);
    },
  };

  before(async () => {
    tmpUploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexora-stt-'));
    const storage = createLocalStorageService(tmpUploadDir);
    const config = makeConfig(tmpUploadDir);
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([
      User.init(),
      InterviewRoom.init(),
      RoomMembership.init(),
      ConsentRecord.init(),
      TranscriptSegment.init(),
    ]);
    const app = createApp(config, { storage, aiClient: mockAiClient });
    httpServer = http.createServer(app);
    io = createSocketServer(httpServer, config);
    app.locals.io = io;
    await new Promise((resolve) => httpServer.listen(0, resolve));
    port = httpServer.address().port;
  });

  beforeEach(async () => {
    sttCalls = 0;
    mockSttHandler = async ({ chunkId }) => ({
      status: 'completed',
      text: `Transcribed ${chunkId}`,
    });
    while (openSockets.length > 0) openSockets.pop().disconnect();
    await Promise.all([
      User.deleteMany({}),
      RefreshToken.deleteMany({}),
      InterviewRoom.deleteMany({}),
      RoomMembership.deleteMany({}),
      ConsentRecord.deleteMany({}),
      TranscriptSegment.deleteMany({}),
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

  async function setupActiveRoom() {
    const host = await registerUser(httpServer, 'SttHost');
    const cand = await registerUser(httpServer, 'SttCand');
    const room = (
      await apiJson(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'STT Room', jobRole: 'Backend Engineer' },
      })
    ).body.room;
    await apiJson(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: cand.token,
      body: { inviteCode: room.inviteCode },
    });
    return { host, cand, room };
  }

  it('requires BOTH participants consent, keeps separate from resume permission, and rejects outsiders', async () => {
    const { host, cand, room } = await setupActiveRoom();
    const eve = await registerUser(httpServer, 'SttEve');

    // Only interviewer grants -> still pending, audio rejected!
    const hostGrant = await apiJson(httpServer, `/api/rooms/${room.id}/consent`, {
      method: 'POST',
      token: host.token,
      body: { decision: 'grant' },
    });
    assert.equal(hostGrant.body.consent.overallState, 'pending');
    assert.equal(hostGrant.body.consent.activeSessionId, null);

    const earlyUpload = await uploadChunk(httpServer, room.id, host.token, {
      chunkId: 'chk-early',
      sessionId: 'fake-session',
      sequence: 0,
      startMs: 1000,
      endMs: 6000,
      durationMs: 5000,
    });
    assert.equal(earlyUpload.status, 403);
    assert.equal(sttCalls, 0);

    // Candidate denies -> denied
    const candDeny = await apiJson(httpServer, `/api/rooms/${room.id}/consent`, {
      method: 'POST',
      token: cand.token,
      body: { decision: 'deny' },
    });
    assert.equal(candDeny.body.consent.overallState, 'denied');

    // Candidate grants -> BOTH granted -> active session created!
    const candGrant = await apiJson(httpServer, `/api/rooms/${room.id}/consent`, {
      method: 'POST',
      token: cand.token,
      body: { decision: 'grant' },
    });
    assert.equal(candGrant.body.consent.overallState, 'active');
    assert.ok(candGrant.body.consent.activeSessionId);

    // Unified candidate consent now also grants AI resume-analysis permission.
    const roomCheck = await apiJson(httpServer, `/api/rooms/${room.id}`, { token: host.token });
    assert.equal(roomCheck.body.room.aiQuestionPermission.status, 'granted');

    // Unauthorized outsider denied on all consent/transcript endpoints
    assert.equal((await apiJson(httpServer, `/api/rooms/${room.id}/consent`, { token: eve.token })).status, 403);
    assert.equal((await apiJson(httpServer, `/api/rooms/${room.id}/transcript`, { token: eve.token })).status, 403);
    assert.equal(
      (
        await uploadChunk(httpServer, room.id, eve.token, {
          chunkId: 'chk-eve',
          sessionId: candGrant.body.consent.activeSessionId,
          sequence: 0,
          startMs: 1000,
          endMs: 6000,
          durationMs: 5000,
        })
      ).status,
      403
    );
  });

  it('attributes speakers from auth, deduplicates retries, orders out-of-order chunks, and deletes cleanly', async () => {
    const { host, cand, room } = await setupActiveRoom();
    await apiJson(httpServer, `/api/rooms/${room.id}/consent`, {
      method: 'POST',
      token: host.token,
      body: { decision: 'grant' },
    });
    const sessionId = (
      await apiJson(httpServer, `/api/rooms/${room.id}/consent`, {
        method: 'POST',
        token: cand.token,
        body: { decision: 'grant' },
      })
    ).body.consent.activeSessionId;

    // Out-of-order arrival: seq 2 (later timestamp) arrives before seq 1 (earlier)
    const lateChunk = await uploadChunk(httpServer, room.id, cand.token, {
      chunkId: 'chk-2',
      sessionId,
      sequence: 1,
      startMs: 10000,
      endMs: 15000,
      durationMs: 5000,
      speakerRole: 'interviewer', // Attempted client spoof must be ignored!
      speakerId: host.user.id,
    });
    assert.equal(lateChunk.status, 200);
    assert.equal(lateChunk.body.segment.speakerRole, 'candidate');
    assert.equal(lateChunk.body.segment.speakerId, cand.user.id);

    const earlyChunk = await uploadChunk(httpServer, room.id, host.token, {
      chunkId: 'chk-1',
      sessionId,
      sequence: 0,
      startMs: 5000,
      endMs: 10000,
      durationMs: 5000,
    });
    assert.equal(earlyChunk.status, 200);
    assert.equal(sttCalls, 2);

    // Duplicate retry must NOT invoke STT again or create a duplicate row
    const dup = await uploadChunk(httpServer, room.id, host.token, {
      chunkId: 'chk-1',
      sessionId,
      sequence: 0,
      startMs: 5000,
      endMs: 10000,
      durationMs: 5000,
    });
    assert.equal(dup.status, 200);
    assert.equal(dup.body.duplicate, true);
    assert.equal(sttCalls, 2);

    // Chronological ordering returned
    const list = await apiJson(httpServer, `/api/rooms/${room.id}/transcript`, {
      token: host.token,
    });
    assert.equal(list.body.segments.length, 2);
    assert.equal(list.body.segments[0].chunkId, 'chk-1');
    assert.equal(list.body.segments[1].chunkId, 'chk-2');

    // Deletion control
    const del = await apiJson(httpServer, `/api/rooms/${room.id}/transcript`, {
      method: 'DELETE',
      token: cand.token,
    });
    assert.equal(del.status, 200);
    assert.equal(del.body.deletedCount, 2);
    assert.equal(await TranscriptSegment.countDocuments({ roomId: room.id }), 0);
  });

  it('discards late STT results when consent is revoked mid-flight (race guard)', async () => {
    const { host, cand, room } = await setupActiveRoom();
    const hostSock = await connectSocket(port, host.token);
    openSockets.push(hostSock);
    await new Promise((r) => hostSock.emit('room:join', { roomId: room.id }, r));

    const leakedSegments = [];
    hostSock.on('transcript:segment', (e) => leakedSegments.push(e));

    await apiJson(httpServer, `/api/rooms/${room.id}/consent`, {
      method: 'POST',
      token: host.token,
      body: { decision: 'grant' },
    });
    const sessionId = (
      await apiJson(httpServer, `/api/rooms/${room.id}/consent`, {
        method: 'POST',
        token: cand.token,
        body: { decision: 'grant' },
      })
    ).body.consent.activeSessionId;

    let releaseStt;
    const sttStarted = new Promise((r) => {
      mockSttHandler = () =>
        new Promise((resolve) => {
          releaseStt = () =>
            resolve({
              status: 'completed',
              text: 'MUST BE DISCARDED AFTER REVOCATION',
            });
          r();
        });
    });

    const uploadPromise = uploadChunk(httpServer, room.id, cand.token, {
      chunkId: 'chk-race',
      sessionId,
      sequence: 0,
      startMs: 1000,
      endMs: 6000,
      durationMs: 5000,
    });
    await sttStarted;

    // Candidate revokes consent while Groq Whisper call is still running!
    const revokeRes = await apiJson(httpServer, `/api/rooms/${room.id}/consent`, {
      method: 'POST',
      token: cand.token,
      body: { decision: 'revoke' },
    });
    assert.equal(revokeRes.body.consent.overallState, 'revoked');
    assert.equal(revokeRes.body.consent.activeSessionId, null);

    // Late STT response arrives after revocation
    releaseStt();
    const lateResult = await uploadPromise;
    assert.equal(lateResult.status, 202);
    assert.equal(lateResult.body.discarded, true);
    assert.equal(lateResult.body.segment, null);

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(leakedSegments.length, 0);
    assert.equal(await TranscriptSegment.countDocuments({ roomId: room.id }), 0);

    // Interview room remains active and unaffected!
    const roomCheck = await apiJson(httpServer, `/api/rooms/${room.id}`, { token: host.token });
    assert.equal(roomCheck.body.room.status, 'active');
  });
});

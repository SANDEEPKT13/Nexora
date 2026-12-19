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
import { Message } from '../src/models/message.model.js';
import { FileRecord } from '../src/models/file.model.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_files_test';
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_DOCX_STUB = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from('[Content_Types].xml word/document.xml'),
]);

function makeConfig(uploadDir) {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5065',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    AI_SERVICE_BASE_URL: 'http://127.0.0.1:8000',
    LOG_LEVEL: 'error',
    JWT_ACCESS_SECRET: 'files-test-jwt-secret-key-with-minimum-32-characters',
    JWT_ACCESS_EXPIRES_IN: '15m',
    REFRESH_TOKEN_EXPIRES_DAYS: '7',
    COOKIE_SECURE: 'false',
    COOKIE_SAME_SITE: 'lax',
    BCRYPT_SALT_ROUNDS: '4',
    AUTH_RATE_LIMIT_MAX: '100',
    AUTH_RATE_LIMIT_WINDOW_MS: '60000',
    STORAGE_DRIVER: 'local',
    LOCAL_UPLOAD_DIR: uploadDir,
    MAX_UPLOAD_SIZE_MB: '1',
  });
}

function apiJson(server, reqPath, { method = 'GET', body, token } = {}) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const headers = {};
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) headers.Authorization = `Bearer ${token}`;

    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          const isJson = (res.headers['content-type'] || '').includes('application/json');
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: isJson ? JSON.parse(raw.toString('utf8')) : raw,
          });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function uploadMultipart(server, reqPath, { token, filename, mimeType, buffer }) {
  const { port } = server.address();
  const form = new FormData();
  const blob = new Blob([buffer], { type: mimeType });
  form.append('file', blob, filename);

  const response = await fetch(`http://127.0.0.1:${port}${reqPath}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });

  const body = await response.json();
  return { status: response.status, body };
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

function waitForEvent(socket, event, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timeout waiting for ${event}`)), timeoutMs);
    socket.once(event, (d) => {
      clearTimeout(t);
      resolve(d);
    });
  });
}

describe('secure file sharing, resume uploads, and preparation (MongoDB)', () => {
  let tmpUploadDir;
  let storage;
  let httpServer;
  let io;
  let port;
  const openSockets = [];

  const track = (s) => {
    openSockets.push(s);
    return s;
  };

  before(async () => {
    tmpUploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexora-uploads-'));
    storage = createLocalStorageService(tmpUploadDir);
    const config = makeConfig(tmpUploadDir);
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    const app = createApp(config, { storage });
    httpServer = http.createServer(app);
    io = createSocketServer(httpServer, config);
    app.locals.io = io;
    await new Promise((resolve) => httpServer.listen(0, resolve));
    port = httpServer.address().port;
  });

  beforeEach(async () => {
    while (openSockets.length > 0) openSockets.pop().disconnect();
    await Promise.all([
      User.deleteMany({}),
      RefreshToken.deleteMany({}),
      InterviewRoom.deleteMany({}),
      RoomMembership.deleteMany({}),
      Message.deleteMany({}),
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

  it('blocks path traversal directly inside the local storage service', async () => {
    await assert.rejects(() => storage.saveFile('../../escape.pdf', VALID_PDF));
    await assert.rejects(() => storage.getFileStream('../secret.env'));
  });

  it('uploads shared files, persists chat metadata, streams hardened download, and notifies peers', async () => {
    const host = await registerUser(httpServer, 'FileHost');
    const cand = await registerUser(httpServer, 'FileCand');

    const room = (
      await apiJson(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'Files Room', jobRole: 'Full-Stack' },
      })
    ).body.room;

    await apiJson(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: cand.token,
      body: { inviteCode: room.inviteCode },
    });

    const candSock = track(await connectSocket(port, cand.token));
    await new Promise((resolve) =>
      candSock.emit('room:join', { roomId: room.id }, resolve)
    );

    const sharedEventPromise = waitForEvent(candSock, 'file:shared');
    const chatEventPromise = waitForEvent(candSock, 'chat:message');

    // Attempted path traversal in original filename must be sanitized.
    const up = await uploadMultipart(httpServer, `/api/rooms/${room.id}/files`, {
      token: host.token,
      filename: '../../notes.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF,
    });

    assert.equal(up.status, 201);
    assert.equal(up.body.file.originalName, 'notes.pdf');
    assert.equal('storageKey' in up.body.file, false);
    assert.equal('storageDriver' in up.body.file, false);
    assert.equal(up.body.message.messageType, 'file');

    const sharedEvt = await sharedEventPromise;
    const chatEvt = await chatEventPromise;
    assert.equal(sharedEvt.file.id, up.body.file.id);
    assert.equal('storageKey' in sharedEvt.file, false);
    assert.equal(chatEvt.file.originalName, 'notes.pdf');

    // Supported PNG + DOCX + TXT upload checks
    const pngUp = await uploadMultipart(httpServer, `/api/rooms/${room.id}/files`, {
      token: cand.token,
      filename: 'diagram.png',
      mimeType: 'image/png',
      buffer: VALID_PNG,
    });
    assert.equal(pngUp.status, 201);

    const docxUp = await uploadMultipart(httpServer, `/api/rooms/${room.id}/files`, {
      token: host.token,
      filename: 'spec.docx',
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: VALID_DOCX_STUB,
    });
    assert.equal(docxUp.status, 201);

    const txtUp = await uploadMultipart(httpServer, `/api/rooms/${room.id}/files`, {
      token: host.token,
      filename: 'prompt.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Hello interview notes'),
    });
    assert.equal(txtUp.status, 201);

    // Download returns exact bytes with hardened headers
    const dl = await apiJson(
      httpServer,
      `/api/rooms/${room.id}/files/${up.body.file.id}/download`,
      { token: cand.token }
    );
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['x-content-type-options'], 'nosniff');
    assert.match(dl.headers['content-disposition'], /^attachment;/);
    assert.equal(dl.body.equals(VALID_PDF), true);

    // Persistent chat history includes populated file metadata
    const history = await apiJson(httpServer, `/api/rooms/${room.id}/messages`, {
      token: cand.token,
    });
    assert.equal(history.status, 200);
    assert.equal(history.body.messages.length, 4);
    assert.equal(history.body.messages[0].file.originalName, 'notes.pdf');

    // Delete file cleans DB + emits file:deleted; message gracefully sets file=null
    const deletedEvtPromise = waitForEvent(candSock, 'file:deleted');
    const del = await apiJson(httpServer, `/api/rooms/${room.id}/files/${up.body.file.id}`, {
      method: 'DELETE',
      token: host.token,
    });
    assert.equal(del.status, 200);
    const delEvt = await deletedEvtPromise;
    assert.equal(delEvt.fileId, up.body.file.id);

    const historyAfterDel = await apiJson(httpServer, `/api/rooms/${room.id}/messages`, {
      token: cand.token,
    });
    const deletedMsg = historyAfterDel.body.messages.find((m) => m.id === up.body.message.id);
    assert.ok(deletedMsg);
    assert.equal(deletedMsg.messageType, 'file');
    assert.equal(deletedMsg.file, null);
  });

  it('rejects spoofed content, unsupported extensions, oversized files, and unauthorized cross-room access', async () => {
    const host = await registerUser(httpServer, 'SecHost');
    const cand = await registerUser(httpServer, 'SecCand');
    const eve = await registerUser(httpServer, 'SecEve');

    const roomA = (
      await apiJson(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'Sec Room A', jobRole: 'Engineer' },
      })
    ).body.room;
    await apiJson(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: cand.token,
      body: { inviteCode: roomA.inviteCode },
    });

    const roomB = (
      await apiJson(httpServer, '/api/rooms', {
        method: 'POST',
        token: eve.token,
        body: { title: 'Sec Room B', jobRole: 'Engineer' },
      })
    ).body.room;

    // Spoofed PDF (plain text inside .pdf)
    const spoofed = await uploadMultipart(httpServer, `/api/rooms/${roomA.id}/files`, {
      token: host.token,
      filename: 'fake.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('not really a pdf'),
    });
    assert.equal(spoofed.status, 400);
    assert.equal(spoofed.body.error.code, 'INVALID_FILE_CONTENT');

    // Unsupported extension (.js)
    const badExt = await uploadMultipart(httpServer, `/api/rooms/${roomA.id}/files`, {
      token: host.token,
      filename: 'script.js',
      mimeType: 'application/javascript',
      buffer: Buffer.from('console.log(1)'),
    });
    assert.equal(badExt.status, 400);
    assert.equal(badExt.body.error.code, 'UNSUPPORTED_FILE_TYPE');

    // Oversized file (> 1 MB test config)
    const tooBig = await uploadMultipart(httpServer, `/api/rooms/${roomA.id}/files`, {
      token: host.token,
      filename: 'huge.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.concat([VALID_PDF, Buffer.alloc(1024 * 1024 + 100)]),
    });
    assert.equal(tooBig.status, 413);
    assert.equal(tooBig.body.error.code, 'FILE_TOO_LARGE');

    // Valid upload in Room A must NOT be accessible to Eve in Room B
    const valid = await uploadMultipart(httpServer, `/api/rooms/${roomA.id}/files`, {
      token: host.token,
      filename: 'private.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF,
    });
    assert.equal(valid.status, 201);

    const eveList = await apiJson(httpServer, `/api/rooms/${roomA.id}/files`, {
      token: eve.token,
    });
    assert.equal(eveList.status, 403);

    const eveCrossDownload = await apiJson(
      httpServer,
      `/api/rooms/${roomB.id}/files/${valid.body.file.id}/download`,
      { token: eve.token }
    );
    assert.equal(eveCrossDownload.status, 404);

    // Zero orphaned DB rows from rejected uploads
    assert.equal(await FileRecord.countDocuments({ roomId: roomA.id }), 1);
  });

  it('restricts resume uploads to candidate PDFs, replaces old resume, and enforces prep RBAC', async () => {
    const host = await registerUser(httpServer, 'ResHost');
    const cand = await registerUser(httpServer, 'ResCand');

    const room = (
      await apiJson(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'Resume Room', jobRole: 'Backend Engineer' },
      })
    ).body.room;
    await apiJson(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: cand.token,
      body: { inviteCode: room.inviteCode },
    });

    // Interviewer cannot upload candidate resume
    const intAttempt = await uploadMultipart(httpServer, `/api/rooms/${room.id}/resume`, {
      token: host.token,
      filename: 'resume.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF,
    });
    assert.equal(intAttempt.status, 403);
    assert.equal(intAttempt.body.error.code, 'CANDIDATE_ONLY');

    // Candidate cannot upload PNG as resume
    const pngResume = await uploadMultipart(httpServer, `/api/rooms/${room.id}/resume`, {
      token: cand.token,
      filename: 'resume.png',
      mimeType: 'image/png',
      buffer: VALID_PNG,
    });
    assert.equal(pngResume.status, 400);

    // Candidate uploads v1 resume, then replaces with v2
    const v1 = await uploadMultipart(httpServer, `/api/rooms/${room.id}/resume`, {
      token: cand.token,
      filename: 'resume-v1.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF,
    });
    assert.equal(v1.status, 201);

    const v2 = await uploadMultipart(httpServer, `/api/rooms/${room.id}/resume`, {
      token: cand.token,
      filename: 'resume-v2.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF,
    });
    assert.equal(v2.status, 201);
    assert.notEqual(v2.body.activeResume.id, v1.body.activeResume.id);

    // Only one resume record exists and interviewer can access it
    assert.equal(await FileRecord.countDocuments({ roomId: room.id, purpose: 'resume' }), 1);
    const listRes = await apiJson(httpServer, `/api/rooms/${room.id}/files`, {
      token: host.token,
    });
    assert.equal(listRes.body.activeResume.originalName, 'resume-v2.pdf');

    // Preparation RBAC & persistence
    const candForbidden = await apiJson(httpServer, `/api/rooms/${room.id}/preparation`, {
      method: 'PATCH',
      token: cand.token,
      body: { jobDescription: 'Hacked JD' },
    });
    assert.equal(candForbidden.status, 403);

    const intForbidden = await apiJson(httpServer, `/api/rooms/${room.id}/preparation`, {
      method: 'PATCH',
      token: host.token,
      body: { candidateSummary: 'Hacked bio' },
    });
    assert.equal(intForbidden.status, 403);

    const candPrep = await apiJson(httpServer, `/api/rooms/${room.id}/preparation`, {
      method: 'PATCH',
      token: cand.token,
      body: {
        candidateExperienceLevel: 'senior',
        candidateSkills: ['Node.js', 'MongoDB', 'node.js'],
        candidateSummary: 'Built distributed APIs.',
      },
    });
    assert.equal(candPrep.status, 200);
    assert.deepEqual(candPrep.body.preparation.candidateSkills, ['Node.js', 'MongoDB']);

    const intPrep = await apiJson(httpServer, `/api/rooms/${room.id}/preparation`, {
      method: 'PATCH',
      token: host.token,
      body: { jobDescription: 'Lead backend services.' },
    });
    assert.equal(intPrep.status, 200);

    const roomFetch = await apiJson(httpServer, `/api/rooms/${room.id}`, {
      token: host.token,
    });
    assert.equal(roomFetch.body.room.preparation.candidateExperienceLevel, 'senior');
    assert.equal(roomFetch.body.room.preparation.jobDescription, 'Lead backend services.');
  });
});

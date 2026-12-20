import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { io as createClient } from 'socket.io-client';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createSocketServer, emitToInterviewers } from '../src/sockets/index.js';
import { User } from '../src/models/user.model.js';
import { RefreshToken } from '../src/models/refreshToken.model.js';
import { InterviewRoom } from '../src/models/interviewRoom.model.js';
import { RoomMembership } from '../src/models/roomMembership.model.js';
import { Message } from '../src/models/message.model.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_rooms_test';

function makeConfig() {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5055',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    AI_SERVICE_BASE_URL: 'http://127.0.0.1:8000',
    LOG_LEVEL: 'error',
    JWT_ACCESS_SECRET: 'rooms-test-jwt-secret-key-with-minimum-32-characters',
    JWT_ACCESS_EXPIRES_IN: '15m',
    REFRESH_TOKEN_EXPIRES_DAYS: '7',
    COOKIE_SECURE: 'false',
    COOKIE_SAME_SITE: 'lax',
    BCRYPT_SALT_ROUNDS: '4',
    AUTH_RATE_LIMIT_MAX: '100',
    AUTH_RATE_LIMIT_WINDOW_MS: '60000',
  });
}

function apiRequest(server, path, { method = 'GET', body, token } = {}) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const headers = {};

    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const req = http.request(
      { hostname: '127.0.0.1', port, path, method, headers },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: raw ? JSON.parse(raw) : null,
          });
        });
      }
    );

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function registerTestUser(server, label) {
  const res = await apiRequest(server, '/api/auth/register', {
    method: 'POST',
    body: {
      name: `User ${label}`,
      email: `${label.toLowerCase()}@example.com`,
      password: 'TestPassword123!',
    },
  });
  assert.equal(res.status, 201);
  return { user: res.body.user, token: res.body.accessToken };
}

function connectSocket(port, token) {
  return new Promise((resolve, reject) => {
    const client = createClient(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      auth: token ? { token } : {},
      reconnection: false,
    });
    const timer = setTimeout(() => {
      client.close();
      reject(new Error('Socket connect timed out'));
    }, 3000);

    client.once('connect', () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once('connect_error', (err) => {
      clearTimeout(timer);
      client.close();
      reject(err);
    });
  });
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, resolve);
  });
}

function waitForEvent(socket, event, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for event "${event}"`));
    }, timeoutMs);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

describe('private interview rooms and Socket.io chat (MongoDB)', () => {
  let httpServer;
  let io;
  let port;
  const openSockets = [];

  const trackSocket = (sock) => {
    openSockets.push(sock);
    return sock;
  };

  before(async () => {
    const config = makeConfig();
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    // Ensure unique indexes (including Message idempotency) finish building before tests run.
    await Promise.all([
      User.init(),
      InterviewRoom.init(),
      RoomMembership.init(),
      Message.init(),
    ]);
    const app = createApp(config);
    httpServer = http.createServer(app);
    io = createSocketServer(httpServer, config);
    app.locals.io = io;
    await new Promise((resolve) => httpServer.listen(0, resolve));
    port = httpServer.address().port;
  });

  beforeEach(async () => {
    while (openSockets.length > 0) {
      const sock = openSockets.pop();
      sock.disconnect();
    }
    await Promise.all([
      User.deleteMany({}),
      RefreshToken.deleteMany({}),
      InterviewRoom.deleteMany({}),
      RoomMembership.deleteMany({}),
      Message.deleteMany({}),
    ]);
  });

  after(async () => {
    while (openSockets.length > 0) {
      openSockets.pop().disconnect();
    }
    if (io) io.close();
    if (httpServer) httpServer.close();
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.connection.close();
    }
  });

  it('assigns creator as interviewer, hides inviteCode from candidate, and supports idempotent rejoin', async () => {
    const interviewer = await registerTestUser(httpServer, 'Alice');
    const candidate = await registerTestUser(httpServer, 'Bob');

    const created = await apiRequest(httpServer, '/api/rooms', {
      method: 'POST',
      token: interviewer.token,
      body: { title: 'System Design Round', jobRole: 'Senior Engineer' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.room.status, 'waiting');
    assert.equal(created.body.room.myRole, 'interviewer');
    assert.ok(created.body.room.inviteCode);

    const inviteCode = created.body.room.inviteCode;
    const roomId = created.body.room.id;

    // Candidate joins room
    const joined = await apiRequest(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: candidate.token,
      body: { inviteCode },
    });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.room.myRole, 'candidate');
    assert.equal(joined.body.room.status, 'active');
    assert.equal(joined.body.room.participantCount, 2);
    assert.equal('inviteCode' in joined.body.room, false);

    // Duplicate joins by existing members remain idempotent
    const rejoinInterviewer = await apiRequest(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: interviewer.token,
      body: { inviteCode },
    });
    const rejoinCandidate = await apiRequest(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: candidate.token,
      body: { inviteCode },
    });
    assert.equal(rejoinInterviewer.body.newlyJoined, false);
    assert.equal(rejoinInterviewer.body.room.myRole, 'interviewer');
    assert.equal(rejoinCandidate.body.newlyJoined, false);
    assert.equal(rejoinCandidate.body.room.myRole, 'candidate');

    const membershipCount = await RoomMembership.countDocuments({ roomId });
    assert.equal(membershipCount, 2);
  });

  it('prevents concurrent joins from exceeding 2-participant capacity', async () => {
    const interviewer = await registerTestUser(httpServer, 'Host');
    const contenders = await Promise.all(
      ['C1', 'C2', 'C3', 'C4', 'C5'].map((name) => registerTestUser(httpServer, name))
    );

    const created = await apiRequest(httpServer, '/api/rooms', {
      method: 'POST',
      token: interviewer.token,
      body: { title: 'Race Test Room', jobRole: 'Backend Engineer' },
    });
    const { id: roomId, inviteCode } = created.body.room;

    const results = await Promise.all(
      contenders.map((c) =>
        apiRequest(httpServer, '/api/rooms/join', {
          method: 'POST',
          token: c.token,
          body: { inviteCode },
        })
      )
    );

    const winners = results.filter((r) => r.status === 200);
    const rejected = results.filter((r) => r.status === 409 && r.body.error.code === 'ROOM_FULL');

    assert.equal(winners.length, 1);
    assert.equal(rejected.length, 4);
    assert.equal(await RoomMembership.countDocuments({ roomId }), 2);
  });

  it('rejects unauthenticated sockets and unauthorized non-members', async () => {
    const interviewer = await registerTestUser(httpServer, 'Owner');
    const outsider = await registerTestUser(httpServer, 'Outsider');

    const created = await apiRequest(httpServer, '/api/rooms', {
      method: 'POST',
      token: interviewer.token,
      body: { title: 'Private Room', jobRole: 'Platform Engineer' },
    });
    const roomId = created.body.room.id;

    // Unauthenticated socket rejected
    await assert.rejects(() => connectSocket(port, null));
    await assert.rejects(() => connectSocket(port, 'invalid.jwt.token'));

    // Non-member REST access denied
    const restRoom = await apiRequest(httpServer, `/api/rooms/${roomId}`, {
      token: outsider.token,
    });
    const restMsgs = await apiRequest(httpServer, `/api/rooms/${roomId}/messages`, {
      token: outsider.token,
    });
    assert.equal(restRoom.status, 403);
    assert.equal(restMsgs.status, 403);

    // Non-member socket join denied
    const outsiderSocket = trackSocket(await connectSocket(port, outsider.token));
    const joinAck = await emitWithAck(outsiderSocket, 'room:join', { roomId });
    assert.equal(joinAck.ok, false);
    assert.equal(joinAck.error.code, 'NOT_ROOM_MEMBER');
  });

  it('persists real-time chat, deduplicates retries, isolates rooms, relays typing & presence', async () => {
    const alice = await registerTestUser(httpServer, 'AliceChat');
    const bob = await registerTestUser(httpServer, 'BobChat');
    const eve = await registerTestUser(httpServer, 'EveOther');

    const roomA = (
      await apiRequest(httpServer, '/api/rooms', {
        method: 'POST',
        token: alice.token,
        body: { title: 'Room A', jobRole: 'Engineer' },
      })
    ).body.room;

    await apiRequest(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: bob.token,
      body: { inviteCode: roomA.inviteCode },
    });

    const roomB = (
      await apiRequest(httpServer, '/api/rooms', {
        method: 'POST',
        token: eve.token,
        body: { title: 'Room B', jobRole: 'Designer' },
      })
    ).body.room;

    const aliceSock = trackSocket(await connectSocket(port, alice.token));
    const bobSock = trackSocket(await connectSocket(port, bob.token));
    const eveSock = trackSocket(await connectSocket(port, eve.token));

    const aliceJoin = await emitWithAck(aliceSock, 'room:join', { roomId: roomA.id });
    const bobJoin = await emitWithAck(bobSock, 'room:join', { roomId: roomA.id });
    await emitWithAck(eveSock, 'room:join', { roomId: roomB.id });

    assert.equal(aliceJoin.ok, true);
    assert.equal(aliceJoin.interviewerChannelJoined, true);
    assert.equal(bobJoin.ok, true);
    assert.equal(bobJoin.interviewerChannelJoined, false);
    assert.equal(bobJoin.onlineUserIds.length, 2);

    // Cross-room isolation spy on Eve in Room B
    let eveReceived = false;
    eveSock.on('chat:message', () => {
      eveReceived = true;
    });

    // Typing indicator reaches peer
    const typingPromise = waitForEvent(bobSock, 'chat:typing');
    aliceSock.emit('chat:typing', { roomId: roomA.id, isTyping: true });
    const typingEvent = await typingPromise;
    assert.equal(typingEvent.userId, alice.user.id);
    assert.equal(typingEvent.isTyping, true);

    // Real-time chat message reaches both & persists
    const msgPromise = waitForEvent(bobSock, 'chat:message');
    const sendAck = await emitWithAck(aliceSock, 'chat:send', {
      roomId: roomA.id,
      content: 'Welcome to the interview!',
      clientMessageId: 'dedupe-id-1',
    });
    const receivedMsg = await msgPromise;
    assert.equal(sendAck.ok, true);
    assert.equal(sendAck.duplicate, false);
    assert.equal(receivedMsg.content, 'Welcome to the interview!');
    assert.equal(receivedMsg.senderRole, 'interviewer');
    assert.equal(eveReceived, false);

    // Duplicate retry with same clientMessageId does not create a second DB row
    const dupAck = await emitWithAck(aliceSock, 'chat:send', {
      roomId: roomA.id,
      content: 'Welcome to the interview!',
      clientMessageId: 'dedupe-id-1',
    });
    assert.equal(dupAck.ok, true);
    assert.equal(dupAck.duplicate, true);
    assert.equal(await Message.countDocuments({ roomId: roomA.id }), 1);

    // History persists via REST
    const history = await apiRequest(httpServer, `/api/rooms/${roomA.id}/messages`, {
      token: bob.token,
    });
    assert.equal(history.status, 200);
    assert.equal(history.body.messages.length, 1);

    // Presence updates when Bob disconnects
    const presenceAfterLeave = waitForEvent(aliceSock, 'presence:update');
    bobSock.disconnect();
    const presenceEvent = await presenceAfterLeave;
    assert.deepEqual(presenceEvent.onlineUserIds, [alice.user.id]);
  });

  it('isolates interviewer-only channel and restricts ending interview to interviewer', async () => {
    const interviewer = await registerTestUser(httpServer, 'Lead');
    const candidate = await registerTestUser(httpServer, 'Applicant');

    const room = (
      await apiRequest(httpServer, '/api/rooms', {
        method: 'POST',
        token: interviewer.token,
        body: { title: 'Security Check Room', jobRole: 'Security Engineer' },
      })
    ).body.room;

    await apiRequest(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: candidate.token,
      body: { inviteCode: room.inviteCode },
    });

    const intSock = trackSocket(await connectSocket(port, interviewer.token));
    const candSock = trackSocket(await connectSocket(port, candidate.token));

    await emitWithAck(intSock, 'room:join', { roomId: room.id });
    await emitWithAck(candSock, 'room:join', { roomId: room.id });

    // Interviewer-only guard event
    const intCheck = await emitWithAck(intSock, 'copilot:subscribe-check', { roomId: room.id });
    const candCheck = await emitWithAck(candSock, 'copilot:subscribe-check', { roomId: room.id });
    assert.equal(intCheck.ok, true);
    assert.equal(candCheck.ok, false);
    assert.equal(candCheck.error.code, 'INTERVIEWER_ONLY');

    // Interviewer-only broadcast must NEVER reach candidate
    let candidateLeaked = false;
    candSock.on('copilot:test-secret', () => {
      candidateLeaked = true;
    });
    const secretPromise = waitForEvent(intSock, 'copilot:test-secret');
    emitToInterviewers(io, room.id, 'copilot:test-secret', { hint: 'Ask about JWT rotation' });
    const secret = await secretPromise;
    assert.equal(secret.hint, 'Ask about JWT rotation');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(candidateLeaked, false);

    // Candidate cannot end the interview
    const candEnd = await apiRequest(httpServer, `/api/rooms/${room.id}/end`, {
      method: 'POST',
      token: candidate.token,
    });
    assert.equal(candEnd.status, 403);
    assert.equal(candEnd.body.error.code, 'INTERVIEWER_ONLY');

    // Interviewer ends the interview and both sockets receive room:ended
    const endedPromise = waitForEvent(candSock, 'room:ended');
    const intEnd = await apiRequest(httpServer, `/api/rooms/${room.id}/end`, {
      method: 'POST',
      token: interviewer.token,
    });
    assert.equal(intEnd.status, 200);
    assert.equal(intEnd.body.room.status, 'completed');
    const endedEvent = await endedPromise;
    assert.equal(endedEvent.status, 'completed');

    // Sending chat after completion is rejected
    const afterEnd = await emitWithAck(intSock, 'chat:send', {
      roomId: room.id,
      content: 'Should be blocked',
      clientMessageId: 'after-end-1',
    });
    assert.equal(afterEnd.ok, false);
    assert.equal(afterEnd.error.code, 'ROOM_COMPLETED');
  });
});

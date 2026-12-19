import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { io as createClient } from 'socket.io-client';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createSocketServer } from '../src/sockets/index.js';
import { buildIceServers } from '../src/utils/iceConfig.js';
import { User } from '../src/models/user.model.js';
import { RefreshToken } from '../src/models/refreshToken.model.js';
import { InterviewRoom } from '../src/models/interviewRoom.model.js';
import { RoomMembership } from '../src/models/roomMembership.model.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_webrtc_test';

function makeConfig(overrides = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5060',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    AI_SERVICE_BASE_URL: 'http://127.0.0.1:8000',
    LOG_LEVEL: 'error',
    JWT_ACCESS_SECRET: 'webrtc-test-jwt-secret-key-with-minimum-32-characters',
    JWT_ACCESS_EXPIRES_IN: '15m',
    REFRESH_TOKEN_EXPIRES_DAYS: '7',
    COOKIE_SECURE: 'false',
    COOKIE_SAME_SITE: 'lax',
    BCRYPT_SALT_ROUNDS: '4',
    AUTH_RATE_LIMIT_MAX: '100',
    AUTH_RATE_LIMIT_WINDOW_MS: '60000',
    STUN_URLS: 'stun:stun.l.google.com:19302',
    TURN_URLS: 'turn:turn.example.com:3478',
    TURN_SHARED_SECRET: 'super-secret-turn-hmac-key-never-sent-to-client',
    TURN_CREDENTIAL_TTL_SECONDS: '3600',
    ...overrides,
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
    if (token) headers.Authorization = `Bearer ${token}`;

    const req = http.request(
      { hostname: '127.0.0.1', port, path, method, headers },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function registerUser(server, label) {
  const res = await apiRequest(server, '/api/auth/register', {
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
    const client = createClient(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      auth: { token },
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
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

function waitForEvent(socket, event, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for "${event}"`)),
      timeoutMs
    );
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

describe('WebRTC ICE config and signaling authorization (MongoDB)', () => {
  let httpServer;
  let io;
  let port;
  const openSockets = [];

  const track = (sock) => {
    openSockets.push(sock);
    return sock;
  };

  before(async () => {
    const config = makeConfig();
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    const app = createApp(config);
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
  });

  it('mints short-lived HMAC-SHA1 TURN credentials without exposing the shared secret', () => {
    const cfg = makeConfig();
    const ice = buildIceServers(cfg, 'user-123');
    assert.equal(ice.hasTurn, true);
    assert.equal(ice.ttlSeconds, 3600);
    assert.ok(ice.expiresAt);

    const turnEntry = ice.iceServers.find((s) => s.username);
    assert.ok(turnEntry);
    assert.ok(turnEntry.username.endsWith(':user-123'));
    assert.equal(JSON.stringify(ice).includes(cfg.TURN_SHARED_SECRET), false);

    const expectedCred = crypto
      .createHmac('sha1', cfg.TURN_SHARED_SECRET)
      .update(turnEntry.username)
      .digest('base64');
    assert.equal(turnEntry.credential, expectedCred);
  });

  it('serves GET /api/rooms/:roomId/ice-servers only to room members', async () => {
    const host = await registerUser(httpServer, 'IceHost');
    const outsider = await registerUser(httpServer, 'IceOutsider');

    const room = (
      await apiRequest(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'ICE Test Room', jobRole: 'SRE' },
      })
    ).body.room;

    const okRes = await apiRequest(httpServer, `/api/rooms/${room.id}/ice-servers`, {
      token: host.token,
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.hasTurn, true);
    assert.equal(JSON.stringify(okRes.body).includes('super-secret-turn-hmac-key'), false);

    const denied = await apiRequest(httpServer, `/api/rooms/${room.id}/ice-servers`, {
      token: outsider.token,
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'NOT_ROOM_MEMBER');
  });

  it('relays SDP offer/answer/ICE/media state only to peer and prevents cross-room leaks', async () => {
    const host = await registerUser(httpServer, 'HostRtc');
    const cand = await registerUser(httpServer, 'CandRtc');
    const eve = await registerUser(httpServer, 'EveRtc');

    const roomA = (
      await apiRequest(httpServer, '/api/rooms', {
        method: 'POST',
        token: host.token,
        body: { title: 'Video Room A', jobRole: 'Engineer' },
      })
    ).body.room;

    await apiRequest(httpServer, '/api/rooms/join', {
      method: 'POST',
      token: cand.token,
      body: { inviteCode: roomA.inviteCode },
    });

    const roomB = (
      await apiRequest(httpServer, '/api/rooms', {
        method: 'POST',
        token: eve.token,
        body: { title: 'Video Room B', jobRole: 'Designer' },
      })
    ).body.room;

    const hostSock = track(await connectSocket(port, host.token));
    const candSock = track(await connectSocket(port, cand.token));
    const eveSock = track(await connectSocket(port, eve.token));

    await emitWithAck(hostSock, 'room:join', { roomId: roomA.id });
    await emitWithAck(candSock, 'room:join', { roomId: roomA.id });
    await emitWithAck(eveSock, 'room:join', { roomId: roomB.id });

    let eveGotSignal = false;
    eveSock.on('webrtc:offer', () => {
      eveGotSignal = true;
    });

    // Offer relayed from host -> cand with server-attached identity
    const offerPromise = waitForEvent(candSock, 'webrtc:offer');
    const offerAck = await emitWithAck(hostSock, 'webrtc:offer', {
      roomId: roomA.id,
      sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' },
    });
    assert.equal(offerAck.ok, true);
    const relayedOffer = await offerPromise;
    assert.equal(relayedOffer.fromUserId, host.user.id);
    assert.equal(relayedOffer.fromRole, 'interviewer');
    assert.equal(relayedOffer.sdp.type, 'offer');

    // Answer relayed from cand -> host
    const answerPromise = waitForEvent(hostSock, 'webrtc:answer');
    const answerAck = await emitWithAck(candSock, 'webrtc:answer', {
      roomId: roomA.id,
      sdp: { type: 'answer', sdp: 'v=0\r\no=- 2 1 IN IP4 127.0.0.1\r\n' },
    });
    assert.equal(answerAck.ok, true);
    const relayedAnswer = await answerPromise;
    assert.equal(relayedAnswer.fromUserId, cand.user.id);
    assert.equal(relayedAnswer.fromRole, 'candidate');

    // ICE candidate relayed
    const icePromise = waitForEvent(candSock, 'webrtc:ice-candidate');
    const iceAck = await emitWithAck(hostSock, 'webrtc:ice-candidate', {
      roomId: roomA.id,
      candidate: { candidate: 'candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host', sdpMid: '0', sdpMLineIndex: 0 },
    });
    assert.equal(iceAck.ok, true);
    const relayedIce = await icePromise;
    assert.equal(relayedIce.fromUserId, host.user.id);

    // Unauthorized Eve cannot signal into Room A
    const eveBlocked = await emitWithAck(eveSock, 'webrtc:offer', {
      roomId: roomA.id,
      sdp: { type: 'offer', sdp: 'v=0\r\nfake' },
    });
    assert.equal(eveBlocked.ok, false);
    assert.equal(eveBlocked.error.code, 'NOT_IN_ROOM');

    // Invalid SDP payload rejected
    const badOffer = await emitWithAck(hostSock, 'webrtc:offer', {
      roomId: roomA.id,
      sdp: { type: 'answer', sdp: 'wrong-type' },
    });
    assert.equal(badOffer.ok, false);
    assert.equal(badOffer.error.code, 'VALIDATION_ERROR');

    // Media state sync & late-join snapshot + peer-left
    const mediaPromise = waitForEvent(candSock, 'media:state');
    hostSock.emit('media:state', {
      roomId: roomA.id,
      audioEnabled: false,
      videoEnabled: true,
      screenSharing: true,
    });
    const mediaState = await mediaPromise;
    assert.equal(mediaState.audioEnabled, false);
    assert.equal(mediaState.screenSharing, true);

    const peerLeftPromise = waitForEvent(hostSock, 'webrtc:peer-left');
    candSock.emit('webrtc:leave', { roomId: roomA.id });
    const leftEvent = await peerLeftPromise;
    assert.equal(leftEvent.userId, cand.user.id);

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(eveGotSignal, false);

    // Signaling blocked after room ends
    await apiRequest(httpServer, `/api/rooms/${roomA.id}/end`, {
      method: 'POST',
      token: host.token,
    });
    const afterEnd = await emitWithAck(hostSock, 'webrtc:offer', {
      roomId: roomA.id,
      sdp: { type: 'offer', sdp: 'v=0\r\nblocked' },
    });
    assert.equal(afterEnd.ok, false);
    assert.equal(afterEnd.error.code, 'ROOM_COMPLETED');
  });
});

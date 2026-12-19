import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/user.model.js';
import { RefreshToken } from '../src/models/refreshToken.model.js';
import { JWT_AUDIENCE, JWT_ISSUER, REFRESH_COOKIE_NAME } from '../src/utils/tokens.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_auth_test';

function makeConfig(overrides = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5050',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    AI_SERVICE_BASE_URL: 'http://127.0.0.1:8000',
    LOG_LEVEL: 'error',
    JWT_ACCESS_SECRET: 'integration-test-jwt-secret-key-minimum-32-characters',
    JWT_ACCESS_EXPIRES_IN: '15m',
    REFRESH_TOKEN_EXPIRES_DAYS: '7',
    COOKIE_SECURE: 'false',
    COOKIE_SAME_SITE: 'lax',
    BCRYPT_SALT_ROUNDS: '4',
    AUTH_RATE_LIMIT_MAX: '50',
    AUTH_RATE_LIMIT_WINDOW_MS: '60000',
    ...overrides,
  });
}

function apiRequest(server, path, { method = 'GET', body, headers = {}, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const payload = body ? JSON.stringify(body) : null;

    const reqHeaders = { ...headers };
    if (payload) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    if (cookie) {
      reqHeaders.Cookie = cookie;
    }

    const req = http.request(
      { hostname: '127.0.0.1', port, path, method, headers: reqHeaders },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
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

function extractRefreshCookie(headers) {
  const setCookie = headers['set-cookie'] || [];
  const match = setCookie.find((entry) => entry.startsWith(`${REFRESH_COOKIE_NAME}=`));
  assert.ok(match, 'Expected HttpOnly refresh cookie in Set-Cookie header');
  assert.match(match, /HttpOnly/i);
  assert.match(match, /Path=\/api\/auth/i);
  assert.match(match, /SameSite=Lax/i);
  return match.split(';')[0];
}

describe('authentication end-to-end (MongoDB)', () => {
  let config;
  let server;

  before(async () => {
    config = makeConfig();
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    const app = createApp(config);
    server = app.listen(0);
  });

  beforeEach(async () => {
    await User.deleteMany({});
    await RefreshToken.deleteMany({});
  });

  after(async () => {
    if (server) server.close();
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.connection.close();
    }
  });

  it('registers user with bcrypt hash, no global role, and sets HttpOnly refresh cookie', async () => {
    const res = await apiRequest(server, '/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Jordan Lee',
        email: 'Jordan@Example.com',
        password: 'StrongPassword123!',
      },
    });

    assert.equal(res.status, 201);
    assert.ok(res.body.accessToken);
    assert.equal(res.body.user.email, 'jordan@example.com');
    assert.equal('passwordHash' in res.body.user, false);
    assert.equal('role' in res.body.user, false);
    assert.equal('refreshToken' in res.body, false);

    extractRefreshCookie(res.headers);

    const dbUser = await User.findOne({ email: 'jordan@example.com' }).select('+passwordHash').lean();
    assert.ok(dbUser.passwordHash);
    assert.notEqual(dbUser.passwordHash, 'StrongPassword123!');
    assert.match(dbUser.passwordHash, /^\$2[aby]\$/);
    assert.equal('role' in dbUser, false);
  });

  it('rejects duplicate email registration with 409', async () => {
    await apiRequest(server, '/api/auth/register', {
      method: 'POST',
      body: { name: 'A User', email: 'dup@example.com', password: 'StrongPassword123!' },
    });

    const dup = await apiRequest(server, '/api/auth/register', {
      method: 'POST',
      body: { name: 'Another', email: 'DUP@example.com', password: 'StrongPassword123!' },
    });

    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'EMAIL_ALREADY_EXISTS');
  });

  it('validates login credentials and returns generic 401 on mismatch', async () => {
    await apiRequest(server, '/api/auth/register', {
      method: 'POST',
      body: { name: 'Sam', email: 'sam@example.com', password: 'CorrectPassword1!' },
    });

    const wrongPw = await apiRequest(server, '/api/auth/login', {
      method: 'POST',
      body: { email: 'sam@example.com', password: 'WrongPassword!' },
    });
    const unknownEmail = await apiRequest(server, '/api/auth/login', {
      method: 'POST',
      body: { email: 'nobody@example.com', password: 'WrongPassword!' },
    });

    assert.equal(wrongPw.status, 401);
    assert.equal(unknownEmail.status, 401);
    assert.equal(wrongPw.body.error.message, unknownEmail.body.error.message);

    const ok = await apiRequest(server, '/api/auth/login', {
      method: 'POST',
      body: { email: 'sam@example.com', password: 'CorrectPassword1!' },
    });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.accessToken);
    extractRefreshCookie(ok.headers);
  });

  it('protects GET /api/auth/me and distinguishes expired tokens', async () => {
    const reg = await apiRequest(server, '/api/auth/register', {
      method: 'POST',
      body: { name: 'Maya', email: 'maya@example.com', password: 'StrongPassword123!' },
    });

    const missing = await apiRequest(server, '/api/auth/me');
    assert.equal(missing.status, 401);

    const expiredToken = jwt.sign({ sub: reg.body.user.id }, config.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
      expiresIn: '-10s',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    const expired = await apiRequest(server, '/api/auth/me', {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    assert.equal(expired.status, 401);
    assert.equal(expired.body.error.code, 'TOKEN_EXPIRED');

    const ok = await apiRequest(server, '/api/auth/me', {
      headers: { Authorization: `Bearer ${reg.body.accessToken}` },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.email, 'maya@example.com');
    assert.equal('passwordHash' in ok.body.user, false);
  });

  it('rotates refresh tokens and revokes entire family on reuse attack', async () => {
    const reg = await apiRequest(server, '/api/auth/register', {
      method: 'POST',
      body: { name: 'Taylor', email: 'taylor@example.com', password: 'StrongPassword123!' },
    });

    const cookie1 = extractRefreshCookie(reg.headers);

    const refresh1 = await apiRequest(server, '/api/auth/refresh', {
      method: 'POST',
      cookie: cookie1,
    });
    assert.equal(refresh1.status, 200);
    const cookie2 = extractRefreshCookie(refresh1.headers);
    assert.notEqual(cookie2, cookie1);

    // Replay the old rotated token (simulating stolen token reuse).
    const replay = await apiRequest(server, '/api/auth/refresh', {
      method: 'POST',
      cookie: cookie1,
    });
    assert.equal(replay.status, 401);
    assert.equal(replay.body.error.code, 'REFRESH_TOKEN_REUSED');

    // Legitimate newest cookie in the same family must now also be revoked.
    const afterReuse = await apiRequest(server, '/api/auth/refresh', {
      method: 'POST',
      cookie: cookie2,
    });
    assert.equal(afterReuse.status, 401);
  });

  it('revokes refresh session on logout and keeps GET /api/health healthy', async () => {
    const reg = await apiRequest(server, '/api/auth/register', {
      method: 'POST',
      body: { name: 'Casey', email: 'casey@example.com', password: 'StrongPassword123!' },
    });
    const cookie = extractRefreshCookie(reg.headers);

    const logout = await apiRequest(server, '/api/auth/logout', {
      method: 'POST',
      cookie,
    });
    assert.equal(logout.status, 200);

    const afterLogout = await apiRequest(server, '/api/auth/refresh', {
      method: 'POST',
      cookie,
    });
    assert.equal(afterLogout.status, 401);

    const health = await apiRequest(server, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.status, 'ok');
    assert.equal(health.body.database.connected, true);
  });

  it('blocks untrusted cross-origin requests on refresh (CSRF defense)', async () => {
    const blocked = await apiRequest(server, '/api/auth/refresh', {
      method: 'POST',
      headers: { Origin: 'https://attacker.example.com' },
    });
    assert.equal(blocked.status, 403);
  });

  it('enforces rate limiting on credential endpoints', async () => {
    const tightConfig = makeConfig({ AUTH_RATE_LIMIT_MAX: '2', AUTH_RATE_LIMIT_WINDOW_MS: '60000' });
    const limitedServer = createApp(tightConfig).listen(0);
    try {
      await apiRequest(limitedServer, '/api/auth/login', {
        method: 'POST',
        body: { email: 'x@example.com', password: 'wrong' },
      });
      await apiRequest(limitedServer, '/api/auth/login', {
        method: 'POST',
        body: { email: 'x@example.com', password: 'wrong' },
      });
      const third = await apiRequest(limitedServer, '/api/auth/login', {
        method: 'POST',
        body: { email: 'x@example.com', password: 'wrong' },
      });
      assert.equal(third.status, 429);
      assert.equal(third.body.error.code, 'RATE_LIMITED');
    } finally {
      limitedServer.close();
    }
  });
});

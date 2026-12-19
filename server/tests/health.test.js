import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';

const validEnv = {
  NODE_ENV: 'test',
  PORT: '5050',
  CLIENT_ORIGIN: 'http://localhost:5173',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/nexora-test',
  AI_SERVICE_BASE_URL: 'http://127.0.0.1:8000',
  LOG_LEVEL: 'info',
  JWT_ACCESS_SECRET: 'test-only-access-secret-key-with-at-least-32-chars',
};

function request(server, path, options = {}) {
  return new Promise((resolve, reject) => {
    const address = server.address();
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: address.port,
        path,
        method: options.method || 'GET',
        headers: options.headers || {},
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: body ? JSON.parse(body) : null,
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

describe('server config validation (loadEnv)', () => {
  it('accepts valid environment values and returns a frozen object', () => {
    const cfg = loadEnv(validEnv);
    assert.equal(cfg.PORT, 5050);
    assert.deepEqual(cfg.CLIENT_ORIGINS, ['http://localhost:5173']);
    assert.equal(Object.isFrozen(cfg), true);
  });

  it('rejects wildcard CLIENT_ORIGIN', () => {
    assert.throws(
      () => loadEnv({ ...validEnv, CLIENT_ORIGIN: '*' }),
      /CLIENT_ORIGIN/
    );
  });

  it('rejects invalid PORT', () => {
    assert.throws(
      () => loadEnv({ ...validEnv, PORT: '99999' }),
      /PORT/
    );
  });

  it('rejects non-mongo MONGODB_URI', () => {
    assert.throws(
      () => loadEnv({ ...validEnv, MONGODB_URI: 'http://localhost:27017' }),
      /MONGODB_URI/
    );
  });

  it('rejects weak JWT_ACCESS_SECRET', () => {
    assert.throws(
      () => loadEnv({ ...validEnv, JWT_ACCESS_SECRET: 'too-short' }),
      /JWT_ACCESS_SECRET/
    );
  });

  it('rejects SameSite=None when COOKIE_SECURE is false', () => {
    assert.throws(
      () =>
        loadEnv({
          ...validEnv,
          COOKIE_SAME_SITE: 'none',
          COOKIE_SECURE: 'false',
        }),
      /COOKIE_SECURE/
    );
  });
});

describe('server HTTP endpoints (no live DB)', () => {
  it('GET /api/health returns 503 degraded when DB is disconnected and hides secrets', async () => {
    const cfg = loadEnv(validEnv);
    const app = createApp(cfg);
    const server = app.listen(0);

    try {
      const res = await request(server, '/api/health');
      assert.equal(res.status, 503);
      assert.equal(res.body.status, 'degraded');
      assert.equal(res.body.service, 'nexora-server');
      assert.equal(res.body.database.connected, false);
      assert.equal(res.body.database.state, 'disconnected');
      assert.equal('MONGODB_URI' in res.body, false);
    } finally {
      server.close();
    }
  });

  it('returns consistent 404 JSON for unknown routes', async () => {
    const cfg = loadEnv(validEnv);
    const app = createApp(cfg);
    const server = app.listen(0);

    try {
      const res = await request(server, '/api/does-not-exist');
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'NOT_FOUND');
    } finally {
      server.close();
    }
  });

  it('rejects disallowed CORS origins with 403', async () => {
    const cfg = loadEnv(validEnv);
    const app = createApp(cfg);
    const server = app.listen(0);

    try {
      const res = await request(server, '/api/health', {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, 'CORS_FORBIDDEN');
    } finally {
      server.close();
    }
  });
});

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';

describe('observability: correlation IDs, readiness, and protected metrics', () => {
  let server;
  let baseUrl;
  const internalSecret = 'obs-test-internal-secret-123456';

  before(async () => {
    const config = loadEnv({
      NODE_ENV: 'test',
      PORT: '5050',
      CLIENT_ORIGIN: 'http://localhost:5173',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/nexora_obs_unused',
      JWT_ACCESS_SECRET: 'obs-test-jwt-secret-key-minimum-32-chars',
      INTERNAL_SERVICE_SECRET: internalSecret,
    });
    const app = createApp(config);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('generates X-Request-Id when missing and preserves valid incoming correlation IDs', async () => {
    const r1 = await fetch(`${baseUrl}/api/health`);
    const generated = r1.headers.get('x-request-id');
    assert.ok(generated && generated.startsWith('req-'));

    const customId = 'corr-abc-12345678';
    const r2 = await fetch(`${baseUrl}/api/health`, {
      headers: { 'X-Request-Id': customId },
    });
    assert.equal(r2.headers.get('x-request-id'), customId);
  });

  it('protects /api/health/metrics with constant-time internal token auth', async () => {
    const unauth = await fetch(`${baseUrl}/api/health/metrics`);
    assert.equal(unauth.status, 401);

    const wrong = await fetch(`${baseUrl}/api/health/metrics`, {
      headers: { 'X-Internal-Service-Token': 'wrong-token-value-1234' },
    });
    assert.equal(wrong.status, 401);

    const ok = await fetch(`${baseUrl}/api/health/metrics`, {
      headers: { 'X-Internal-Service-Token': internalSecret },
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.service, 'nexora-server');
    assert.ok(body.http.totalRequests >= 2);
    assert.ok(body.memoryMb.rss > 0);
  });

  it('exposes /api/health/ready returning 503 when database is disconnected', async () => {
    const res = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.status, 'not_ready');
    assert.equal(body.checks.internal_auth_configured, true);
  });
});

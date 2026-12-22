const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');

process.env.JWT_SECRET = 'test-only-secret';
process.env.DATA_SOURCE = 'fixture';

const baseConfig = require('../src/config');
const { createApp } = require('../src/app');
const { createLoginRateLimiter } = require('../src/middleware/loginRateLimit');

function listen(app) {
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function appWith(overrides) {
  return createApp({ config: { ...baseConfig, ...overrides } });
}

async function loginRequest(port, { forwardedFor } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
    },
    body: JSON.stringify({ email: 'user@example.test', password: 'valid-pass' }),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

test('login is rate limited per IP after the configured maximum', async () => {
  const { server, port } = await listen(appWith({ loginRateLimit: { max: 2, windowMs: 60000 } }));
  try {
    assert.equal((await loginRequest(port)).status, 200);
    assert.equal((await loginRequest(port)).status, 200);
    const limited = await loginRequest(port);
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  } finally {
    server.close();
  }
});

test('each app instance has its own rate-limit window', async () => {
  const first = await listen(appWith({ loginRateLimit: { max: 1, windowMs: 60000 } }));
  const second = await listen(appWith({ loginRateLimit: { max: 1, windowMs: 60000 } }));
  try {
    assert.equal((await loginRequest(first.port)).status, 200);
    assert.equal((await loginRequest(first.port)).status, 429);
    assert.equal((await loginRequest(second.port)).status, 200);
  } finally {
    first.server.close();
    second.server.close();
  }
});

test('behind a trusted proxy the limiter keys on the forwarded client address', async () => {
  const { server, port } = await listen(
    appWith({ trustProxy: 1, loginRateLimit: { max: 1, windowMs: 60000 } }),
  );
  try {
    assert.equal((await loginRequest(port, { forwardedFor: '10.0.0.1' })).status, 200);
    assert.equal((await loginRequest(port, { forwardedFor: '10.0.0.1' })).status, 429);
    assert.equal((await loginRequest(port, { forwardedFor: '10.0.0.2' })).status, 200);
  } finally {
    server.close();
  }
});

test('an invalid rate-limit configuration fails closed', async () => {
  const middleware = createLoginRateLimiter({ max: 0 });
  await new Promise((resolve) => {
    middleware({ ip: '127.0.0.1' }, {}, (error) => {
      assert.equal(error.status, 503);
      assert.equal(error.code, 'CONFIG_ERROR');
      resolve();
    });
  });
});

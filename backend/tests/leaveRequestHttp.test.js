const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');

process.env.JWT_SECRET = 'test-only-secret';
process.env.DATA_SOURCE = 'fixture';

const { createApp } = require('../src/app');

function listen(app) {
  const server = http.createServer(app);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

async function api(port, method, path, { token, body } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

async function login(port, email) {
  const result = await api(port, 'POST', '/api/v1/auth/login', { body: { email, password: 'valid-pass' } });
  assert.equal(result.status, 200);
  return result.body.data.accessToken;
}

test('leave request routes require a session', async (t) => {
  const { server, port } = await listen(createApp());
  t.after(() => server.close());
  for (const [method, path] of [['POST', '/api/v1/leave-requests'], ['GET', '/api/v1/leave-requests/mine'], ['GET', '/api/v1/leave-requests/inbox'],
    ['POST', '/api/v1/leave-requests/x/decision'], ['POST', '/api/v1/leave-requests/x/cancel']]) {
    assert.equal((await api(port, method, path)).status, 401, `${method} ${path}`);
  }
});

test('an employee submits, sees it in mine, cannot see an inbox, and cannot decide', async (t) => {
  const { server, port } = await listen(createApp());
  t.after(() => server.close());
  const token = await login(port, 'user@example.test');
  const date = new Date(Date.now() + 14 * 86400000);
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() + 1);
  const day = date.toISOString().slice(0, 10);

  const created = await api(port, 'POST', '/api/v1/leave-requests', { token, body: { leaveType: 'vacation', startDate: day, endDate: day } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, 'pending_checker');

  const invalid = await api(port, 'POST', '/api/v1/leave-requests', { token, body: { leaveType: 'nope', startDate: day, endDate: day } });
  assert.equal(invalid.status, 400);

  const mine = await api(port, 'GET', '/api/v1/leave-requests/mine', { token });
  assert.equal(mine.body.data.rows.length, 1);
  assert.equal((await api(port, 'GET', '/api/v1/leave-requests/inbox', { token })).body.data.rows.length, 0);

  const own = await api(port, 'POST', `/api/v1/leave-requests/${created.body.data.requestUid}/decision`, { token, body: { action: 'approve' } });
  assert.equal(own.status, 403);
  const adminToken = await login(port, 'admin@example.test');
  const byAdmin = await api(port, 'POST', `/api/v1/leave-requests/${created.body.data.requestUid}/decision`, { token: adminToken, body: { action: 'approve' } });
  assert.equal(byAdmin.status, 403, 'an admin is not an approver');

  const cancelled = await api(port, 'POST', `/api/v1/leave-requests/${created.body.data.requestUid}/cancel`, { token });
  assert.equal(cancelled.body.data.status, 'cancelled');
});

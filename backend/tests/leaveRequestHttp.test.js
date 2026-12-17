const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const zlib = require('node:zlib');

process.env.JWT_SECRET = 'test-only-secret';
process.env.DATA_SOURCE = 'fixture';

const fixtures = require('../src/dev/fixtures');
const { createApp } = require('../src/app');

// node --test runs each file in its own process, so adding a contract employee here cannot leak into other suites.
fixtures.employees.push({
  employeeUid: '44444444-4444-4444-4444-444444444444', employeeId: 'E-CONTRACT', firstNameTh: 'จ้างเหมา', lastNameTh: 'ตัวอย่าง',
  email: 'contract@example.test', passwordHash: fixtures.employees[0].passwordHash, department: 'ภาควิชา', position: 'เจ้าหน้าที่ธุรการ',
  employeeType: 'contract', status: 'active', role: 'user', lockedUntil: null,
});

fixtures.employees.push({
  employeeUid: '55555555-5555-5555-5555-555555555555', employeeId: 'E-OUTSIDER', firstNameTh: 'บุคคลภายนอก', lastNameTh: 'ตัวอย่าง',
  email: 'outsider@example.test', passwordHash: fixtures.employees[0].passwordHash, department: 'ภาควิชา', position: 'เจ้าหน้าที่',
  employeeType: 'university', status: 'active', role: 'user', lockedUntil: null,
});
const CONTRACT = '44444444-4444-4444-4444-444444444444';
const ADMIN_UID = '11111111-1111-1111-1111-111111111111';
const CHECKER_UID = '22222222-2222-2222-2222-222222222222'; // user@example.test sits on the committee as ผู้ตรวจสอบระดับงาน
fixtures.orgMemberships.push({ employeeUid: CONTRACT, orgUnitCode: 'DIV_OFFICE' });

function crc32(buf) {
  let c; let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n += 1) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png() {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(40, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8;
  const raw = Buffer.alloc(41 * 16, 0x80);
  for (let y = 0; y < 16; y += 1) raw[y * 41] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const SIG = `data:image/png;base64,${png().toString('base64')}`;

function listen(app) {
  const server = http.createServer(app);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

async function raw(port, method, path, { token, body } = {}) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function api(port, method, path, options) {
  const response = await raw(port, method, path, options);
  return { status: response.status, body: await response.json() };
}

async function login(port, email) {
  const result = await api(port, 'POST', '/api/v1/auth/login', { body: { email, password: 'valid-pass' } });
  assert.equal(result.status, 200);
  return result.body.data.accessToken;
}

function nextWorkday(offset) {
  const date = new Date(Date.now() + offset * 86400000);
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

test('leave request routes require a session', async (t) => {
  const { server, port } = await listen(createApp());
  t.after(() => server.close());
  for (const [method, path] of [['POST', '/api/v1/leave-requests'], ['GET', '/api/v1/leave-requests/mine'], ['GET', '/api/v1/leave-requests/inbox'],
    ['GET', '/api/v1/leave-requests/committee'], ['GET', '/api/v1/leave-requests/committees'], ['PUT', '/api/v1/leave-requests/committees/DIV_OFFICE'],
    ['POST', '/api/v1/leave-requests/x/decision'], ['POST', '/api/v1/leave-requests/x/cancel'], ['GET', '/api/v1/leave-requests/x/form'],
    ['GET', '/api/v1/leave-requests/x/attachments/y']]) {
    assert.equal((await api(port, method, path)).status, 401, `${method} ${path}`);
  }
});

test('staff who are not พนักงานส่วนงานจ้างเหมา are told to use the ERP (403)', async (t) => {
  const { server, port } = await listen(createApp());
  t.after(() => server.close());
  const token = await login(port, 'user@example.test'); // employee_type = department
  const day = nextWorkday(14);
  const result = await api(port, 'POST', '/api/v1/leave-requests', {
    token, body: { leaveType: 'vacation', startDate: day, endDate: day, contactAddress: 'x', contactPhone: '0812345678', signature: SIG },
  });
  assert.equal(result.status, 403);
  assert.equal(result.body.error.code, 'LEAVE_REQUEST_NOT_ELIGIBLE');
});

test('the owner sets the unit committee; a contract employee files, the committee decides in order, the form prints', async (t) => {
  const { server, port } = await listen(createApp());
  t.after(() => server.close());
  const token = await login(port, 'contract@example.test');
  const adminToken = await login(port, 'admin@example.test');
  const checker = await login(port, 'user@example.test');
  const outsider = await login(port, 'outsider@example.test');
  const day = nextWorkday(14);
  const body = (extra = {}) => ({ leaveType: 'vacation', startDate: day, endDate: day, contactAddress: '1 ถนนทดสอบ', contactPhone: '081-234-5678', signature: SIG, ...extra });

  // No committee yet: the unit cannot take requests, and the screen can say why.
  const before = await api(port, 'GET', '/api/v1/leave-requests/committee', { token });
  assert.equal(before.status, 200);
  assert.equal(before.body.data.ready, false);
  const refused = await api(port, 'POST', '/api/v1/leave-requests', { token, body: body() });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'COMMITTEE_NOT_CONFIGURED');

  // Only the owner (ADMIN) manages the committee.
  const assignments = { section_checker: CHECKER_UID, senior_supervisor: ADMIN_UID };
  assert.equal((await api(port, 'PUT', '/api/v1/leave-requests/committees/DIV_OFFICE', { token: checker, body: { assignments } })).status, 403);
  assert.equal((await api(port, 'GET', '/api/v1/leave-requests/committees', { token: checker })).status, 403);
  assert.equal((await api(port, 'PUT', '/api/v1/leave-requests/committees/DIV_OFFICE', { token: adminToken, body: { assignments: { first_supervisor: ADMIN_UID, senior_supervisor: ADMIN_UID } } })).status, 400, 'one person, one role');
  const saved = await api(port, 'PUT', '/api/v1/leave-requests/committees/DIV_OFFICE', { token: adminToken, body: { assignments } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.ready, true);
  const all = await api(port, 'GET', '/api/v1/leave-requests/committees', { token: adminToken });
  assert.equal(all.body.data.units.length, 3);
  assert.equal(all.body.data.roles.length, 4);

  const shown = await api(port, 'GET', '/api/v1/leave-requests/committee', { token });
  assert.deepEqual(shown.body.data.rows.map((r) => [r.stage, r.roleLabel, r.format]), [[1, 'ผู้ตรวจสอบระดับงาน/สาขา/หลักสูตร', 'โครงสร้าง'], [4, 'ผู้บังคับบัญชาระดับสูง', 'โครงสร้าง']]);

  const invalid = await api(port, 'POST', '/api/v1/leave-requests', { token, body: { leaveType: 'nope', startDate: day, endDate: day } });
  assert.equal(invalid.status, 400);

  const file = { fileName: 'cert.pdf', contentType: 'application/pdf', dataBase64: Buffer.from('%PDF-1.4 test').toString('base64') };
  const created = await api(port, 'POST', '/api/v1/leave-requests', { token, body: body({ attachments: [file] }) });
  assert.equal(created.status, 201);
  const { requestUid } = created.body.data;
  assert.equal(created.body.data.status, 'pending');
  assert.equal(created.body.data.currentStage, 1);
  assert.equal(created.body.data.attachments.length, 1);

  assert.equal((await api(port, 'GET', '/api/v1/leave-requests/mine', { token })).body.data.rows.length, 1);
  assert.equal((await api(port, 'GET', '/api/v1/leave-requests/inbox', { token })).body.data.rows.length, 0);
  assert.equal((await api(port, 'GET', '/api/v1/leave-requests/inbox', { token: outsider })).body.data.rows.length, 0);
  const decision = (who, extra = { action: 'approve', signature: SIG }) => api(port, 'POST', `/api/v1/leave-requests/${requestUid}/decision`, { token: who, body: extra });
  assert.equal((await decision(token)).status, 403, 'not your own');
  assert.equal((await decision(outsider)).status, 403);

  const seat = await api(port, 'GET', '/api/v1/leave-requests/inbox?stage=1', { token: checker });
  assert.equal(seat.body.data.rows.length, 1, 'a plain user with a committee seat sees the request waiting at that seat');
  assert.equal((await decision(checker, { action: 'approve' })).status, 400, 'a signature is required');
  const verified = await decision(checker, { action: 'approve', signature: SIG, note: 'ถูกต้อง' });
  assert.equal(verified.body.data.request.currentStage, 4);
  assert.equal((await decision(checker)).status, 403, 'the seat that signed cannot sign the last stage');
  assert.equal((await api(port, 'GET', '/api/v1/leave-requests/inbox', { token: checker })).body.data.rows.length, 0);
  assert.equal((await api(port, 'GET', '/api/v1/leave-requests/inbox?stage=9', { token: adminToken })).status, 400);
  const decided = await decision(adminToken);
  assert.equal(decided.body.data.request.status, 'approved');

  const form = await raw(port, 'GET', `/api/v1/leave-requests/${requestUid}/form`, { token });
  assert.equal(form.status, 200);
  assert.equal(form.headers.get('content-type'), 'application/pdf');
  assert.equal(form.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(Buffer.from(await form.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  assert.equal((await raw(port, 'GET', `/api/v1/leave-requests/${requestUid}/form`, { token: checker })).status, 200, 'a committee member of the request may print it');
  assert.equal((await raw(port, 'GET', `/api/v1/leave-requests/${requestUid}/form`, { token: outsider })).status, 403);

  const download = await raw(port, 'GET', `/api/v1/leave-requests/${requestUid}/attachments/${created.body.data.attachments[0].attachmentUid}`, { token: adminToken });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /^attachment; /);
  assert.equal(Buffer.from(await download.arrayBuffer()).toString(), '%PDF-1.4 test');
});

test('a request larger than the default JSON limit but within the attachment limit is accepted on this route only', async (t) => {
  const { server, port } = await listen(createApp());
  t.after(() => server.close());
  const token = await login(port, 'contract@example.test');
  const adminToken = await login(port, 'admin@example.test');
  await api(port, 'PUT', '/api/v1/leave-requests/committees/DIV_OFFICE', { token: adminToken, body: { assignments: { senior_supervisor: ADMIN_UID } } });
  const day = nextWorkday(21);
  const big = Buffer.concat([Buffer.from('%PDF-1.4'), Buffer.alloc(1500 * 1024)]).toString('base64'); // ~2 MB of base64, over the 1 MB default
  const result = await api(port, 'POST', '/api/v1/leave-requests', {
    token, body: { leaveType: 'sick', startDate: day, endDate: day, contactAddress: 'x', contactPhone: '0812345678', signature: SIG, attachments: [{ fileName: 'big.pdf', contentType: 'application/pdf', dataBase64: big }] },
  });
  assert.equal(result.status, 201);
  const elsewhere = await api(port, 'POST', '/api/v1/auth/login', { body: { email: 'a'.repeat(1_100_000), password: 'x' } });
  // The existing error handler reports body-parser's 413 as a 500; either way the larger limit is not granted here.
  assert.ok([413, 500].includes(elsewhere.status), `other routes keep the 1 MB limit (got ${elsewhere.status})`);
});

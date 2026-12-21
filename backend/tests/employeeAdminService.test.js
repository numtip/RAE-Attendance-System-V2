/** Owner adds/edits people: admin only, validation, new UUIDv4, duplicates become 409, fixture data refuses (503). */
const assert = require('node:assert/strict');
const test = require('node:test');

const { createEmployeeAdminService } = require('../src/services/employeeAdminService');

const ADMIN = { employeeUid: 'a0000000-0000-4000-8000-000000000001', role: 'admin' };
const person = { employeeId: '4000', titleTh: 'ผศ.ดร.', firstNameTh: 'ทดสอบ', lastNameTh: 'ผู้อำนวยการ', email: 'director@example.test', department: 'สำนักวิจัยฯ', position: 'ผู้อำนวยการ', employeeType: 'university' };

function fake(overrides = {}) {
  const calls = [];
  const employees = {
    async createPerson(p, actor) { calls.push(['create', p, actor]); },
    async updatePerson(uid, fields, actor) { calls.push(['update', uid, fields, actor]); return Object.keys(fields); },
    ...overrides,
  };
  return { calls, service: createEmployeeAdminService({ repositories: { employees } }) };
}
const status = (promise) => promise.then(() => null, (error) => error.status);

test('only an administrator may add or edit people', async () => {
  const { service, calls } = fake();
  for (const role of ['user', 'executive', 'manager', undefined]) {
    assert.equal(await status(service.create({ ...ADMIN, role }, person)), 403);
    assert.equal(await status(service.update({ ...ADMIN, role }, 'u', { firstNameTh: 'x' })), 403);
  }
  assert.equal(calls.length, 0);
});

test('create trims, allocates a UUIDv4 and stores an active user', async () => {
  const { service, calls } = fake();
  const result = await service.create(ADMIN, { ...person, employeeId: ' 4000 ', position: '  ' });
  assert.match(result.employeeUid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(result.role, 'user');
  assert.equal(result.status, 'active');
  assert.equal(calls[0][1].employeeId, '4000');
  assert.equal(calls[0][1].position, null);
  assert.equal(calls[0][2], ADMIN.employeeUid);
});

test('create rejects missing, malformed and unknown values', async () => {
  const { service, calls } = fake();
  for (const bodyPatch of [{ employeeId: '' }, { employeeId: 'a b' }, { firstNameTh: ' ' }, { email: 'nope' }, { department: '' }, { employeeType: 'admin' }, { lastNameTh: 'x'.repeat(101) }, { titleTh: 5 }]) {
    assert.equal(await status(service.create(ADMIN, { ...person, ...bodyPatch })), 400, JSON.stringify(bodyPatch));
  }
  assert.equal(await status(service.create(ADMIN, null)), 400);
  assert.equal(calls.length, 0);
});

test('update touches only the given fields, refuses blank required ones and type changes', async () => {
  const { service, calls } = fake();
  const result = await service.update(ADMIN, 'u1', { employeeId: '4001', position: '' });
  assert.deepEqual(result.changed, ['employeeId', 'position']);
  assert.deepEqual(calls[0][2], { employeeId: '4001', position: null });
  assert.equal(await status(service.update(ADMIN, 'u1', { firstNameTh: '' })), 400);
  assert.equal(await status(service.update(ADMIN, 'u1', { employeeType: 'contract' })), 400);
  assert.equal(await status(service.update(ADMIN, 'u1', {})), 400);
});

test('a duplicate code or email is a 409, an unknown person a 404, fixture data a 503', async () => {
  const dup = (field) => async () => { const e = new Error('dup'); e.code = 'EMPLOYEE_DUPLICATE'; e.field = field; throw e; };
  assert.equal(await status(fake({ createPerson: dup('employeeId') }).service.create(ADMIN, person)), 409);
  assert.equal(await status(fake({ updatePerson: dup('email') }).service.update(ADMIN, 'u1', { email: 'a@b.co' })), 409);
  assert.equal(await status(fake({ updatePerson: async () => null }).service.update(ADMIN, 'nobody', { firstNameTh: 'x' })), 404);
  assert.equal(await status(fake({ createPerson: undefined }).service.create(ADMIN, person)), 503);
});

test('role: only user/executive, never your own, and not at creation', async () => {
  const { service, calls } = fake();
  const result = await service.update(ADMIN, 'u1', { role: 'executive' });
  assert.deepEqual(result.changed, ['role']);
  assert.deepEqual(calls[0][2], { role: 'executive' });
  for (const role of ['admin', 'manager', 'EXECUTIVE', '', null]) assert.equal(await status(service.update(ADMIN, 'u1', { role })), 400, String(role));
  assert.equal(await status(service.update(ADMIN, ADMIN.employeeUid, { role: 'user' })), 400);
  assert.equal(await status(service.create(ADMIN, { ...person, role: 'executive' })), 400);
});

test('attendanceExempt is a real boolean, set on edit only through the same audited update', async () => {
  const { service, calls } = fake();
  await service.update(ADMIN, 'u1', { attendanceExempt: true });
  await service.update(ADMIN, 'u1', { attendanceExempt: false });
  assert.deepEqual(calls.map((c) => c[2]), [{ attendanceExempt: 1 }, { attendanceExempt: 0 }]);
  for (const value of ['true', 1, null]) assert.equal(await status(service.update(ADMIN, 'u1', { attendanceExempt: value })), 400, String(value));
});

test('endDate: a real past or present day or null, and never your own account', async () => {
  const { service, calls } = fake();
  await service.update(ADMIN, 'u1', { endDate: '2026-11-30' });
  await service.update(ADMIN, 'u1', { endDate: null });
  assert.deepEqual(calls.map((c) => c[2]), [{ endDate: '2026-11-30' }, { endDate: null }]);
  for (const value of ['2026-02-31', '30/11/2026', '2999-01-01', '', 5]) assert.equal(await status(service.update(ADMIN, 'u1', { endDate: value })), 400, String(value));
  assert.equal(await status(service.update(ADMIN, ADMIN.employeeUid, { endDate: '2026-11-30' })), 400);
});

test('a protected role or an SSO-bound e-mail is a 409', async () => {
  const coded = (code) => async () => { throw Object.assign(new Error(code), { code }); };
  assert.equal(await status(fake({ updatePerson: coded('EMPLOYEE_ROLE_PROTECTED') }).service.update(ADMIN, 'u1', { role: 'user' })), 409);
  assert.equal(await status(fake({ updatePerson: coded('EMPLOYEE_EMAIL_LINKED') }).service.update(ADMIN, 'u1', { email: 'a@b.co' })), 409);
});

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

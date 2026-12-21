/**
 * Owner adds/edits people on the REAL MariaDB schema (migrations 002 + 033 + 040 + 041 + 042): the row, its audit row and the
 * unique keys. Skipped where no database exists.
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');

const { isDatabaseConfigured, createMariaDbRepositories } = require('../src/repositories/mariadbRepositories');
const { getPool, closePool } = require('../src/db/pool');
const { createEmployeeAdminService } = require('../src/services/employeeAdminService');

function shouldRunMariaDb() {
  if (process.env.RUN_MARIADB_TESTS === '1') return true;
  if (process.env.CI === 'true' || process.env.CI === '1') return isDatabaseConfigured();
  return false;
}

test('employee admin on MariaDB', { skip: !shouldRunMariaDb() }, async (t) => {
  const pool = getPool(require('../src/config').database);
  const repositories = createMariaDbRepositories();
  const service = createEmployeeAdminService({ repositories });
  const tag = randomUUID().slice(0, 8);
  const admin = { employeeUid: randomUUID(), role: 'admin' };
  const body = (n) => ({ employeeId: `EA${tag}${n}`, titleTh: 'ผศ.ดร.', firstNameTh: 'ทดสอบ', lastNameTh: `ผู้บริหาร${n}`, email: `ea-${tag}-${n}@employee-admin.test`, department: 'สำนักวิจัยฯ', position: 'ผู้อำนวยการ', employeeType: 'university' });
  const created = [];
  t.after(async () => {
    await pool.query('DELETE FROM employee_admin_audit WHERE actor_uid = ?', [admin.employeeUid]).catch(() => {});
    if (created.length) await pool.query('DELETE FROM employees WHERE employee_uid IN (?)', [created]).catch(() => {});
    await closePool();
  });

  const first = await service.create(admin, body(1));
  created.push(first.employeeUid);
  const [[row]] = await pool.query('SELECT employee_id, title_th, first_name_th, status, role, employee_type FROM employees WHERE employee_uid = ?', [first.employeeUid]);
  assert.deepEqual({ ...row }, { employee_id: `EA${tag}1`, title_th: 'ผศ.ดร.', first_name_th: 'ทดสอบ', status: 'active', role: 'user', employee_type: 'university' });
  const [audit1] = await pool.query('SELECT action, actor_uid, before_json, after_json FROM employee_admin_audit WHERE employee_uid = ?', [first.employeeUid]);
  assert.equal(audit1.length, 1);
  assert.equal(audit1[0].action, 'create');
  assert.equal(audit1[0].before_json, null);
  assert.equal(JSON.parse(audit1[0].after_json).employeeId, `EA${tag}1`);

  await t.test('the new person shows up where the committee picks people', async () => {
    const people = await repositories.employees.list();
    assert.ok(people.some((p) => p.employeeUid === first.employeeUid && p.titleTh === 'ผศ.ดร.'));
  });

  await t.test('a duplicate code or email is refused and writes nothing', async () => {
    await assert.rejects(service.create(admin, body(1)), (e) => e.status === 409 && e.details.field === 'employeeId');
    await assert.rejects(service.create(admin, { ...body(2), email: body(1).email }), (e) => e.status === 409 && e.details.field === 'email');
    const [[count]] = await pool.query('SELECT COUNT(*) AS n FROM employees WHERE employee_id IN (?, ?)', [`EA${tag}1`, `EA${tag}2`]);
    assert.equal(count.n, 1);
  });

  await t.test('edit changes only what differs and audits before/after', async () => {
    const result = await service.update(admin, first.employeeUid, { employeeId: `EA${tag}9`, firstNameTh: 'ทดสอบ', position: 'รองผู้อำนวยการ' });
    assert.deepEqual(result.changed.sort(), ['employeeId', 'position']);
    const [[after]] = await pool.query('SELECT employee_id, position FROM employees WHERE employee_uid = ?', [first.employeeUid]);
    assert.deepEqual({ ...after }, { employee_id: `EA${tag}9`, position: 'รองผู้อำนวยการ' });
    const [audit] = await pool.query("SELECT before_json, after_json FROM employee_admin_audit WHERE employee_uid = ? AND action = 'update'", [first.employeeUid]);
    assert.deepEqual(JSON.parse(audit[0].before_json), { employeeId: `EA${tag}1`, position: 'ผู้อำนวยการ' });
    assert.deepEqual(JSON.parse(audit[0].after_json), { employeeId: `EA${tag}9`, position: 'รองผู้อำนวยการ' });
    const again = await service.update(admin, first.employeeUid, { position: 'รองผู้อำนวยการ' });
    assert.deepEqual(again.changed, []);
    const [audit2] = await pool.query("SELECT id FROM employee_admin_audit WHERE employee_uid = ? AND action = 'update'", [first.employeeUid]);
    assert.equal(audit2.length, 1, 'an unchanged save writes no audit row');
  });

  await t.test('editing onto an existing code is refused; an unknown person is 404', async () => {
    const second = await service.create(admin, body(3));
    created.push(second.employeeUid);
    await assert.rejects(service.update(admin, second.employeeUid, { employeeId: `EA${tag}9` }), (e) => e.status === 409);
    await assert.rejects(service.update(admin, randomUUID(), { position: 'x' }), (e) => e.status === 404);
  });

  await t.test('an approved SSO link blocks an e-mail change, other fields still change', async () => {
    const person = await service.create(admin, body(4));
    created.push(person.employeeUid);
    const [[provider]] = await pool.query("SELECT id FROM identity_providers WHERE provider_key = 'mju_sso'");
    await pool.query(
      `INSERT INTO employee_identity_links (employee_uid, provider_id, provider_subject, email_snapshot, status, source, approved_by, approved_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'approved', 'test', 'test', NOW(), NOW(), NOW())`, [person.employeeUid, provider.id, `subject-${tag}`, body(4).email],
    );
    t.after(() => pool.query('DELETE FROM employee_identity_links WHERE employee_uid = ?', [person.employeeUid]).catch(() => {}));
    await assert.rejects(service.update(admin, person.employeeUid, { email: `new-${tag}@employee-admin.test` }), (e) => e.status === 409 && e.code === 'EMPLOYEE_EMAIL_LINKED');
    const [[row]] = await pool.query('SELECT email FROM employees WHERE employee_uid = ?', [person.employeeUid]);
    assert.equal(row.email, body(4).email);
    const ok = await service.update(admin, person.employeeUid, { position: 'ตำแหน่งใหม่', email: body(4).email });
    assert.deepEqual(ok.changed, ['position']);
  });

  await t.test('role change: executive gets the organization grant once, both audited; protected roles are refused', async () => {
    const person = await service.create(admin, body(5));
    created.push(person.employeeUid);
    t.after(() => pool.query('DELETE FROM authorization_grants WHERE employee_uid = ?', [person.employeeUid]).catch(() => {}));
    await service.update(admin, person.employeeUid, { role: 'executive' });
    await service.update(admin, person.employeeUid, { role: 'user' });
    await service.update(admin, person.employeeUid, { role: 'executive' });
    const [[row]] = await pool.query('SELECT role FROM employees WHERE employee_uid = ?', [person.employeeUid]);
    assert.equal(row.role, 'executive');
    const [grants] = await pool.query("SELECT scope_type, role FROM authorization_grants WHERE employee_uid = ?", [person.employeeUid]);
    assert.equal(grants.length, 1, 'the grant is added once, not per change');
    assert.deepEqual({ ...grants[0] }, { scope_type: 'organization', role: 'EXECUTIVE' });
    const [audit] = await pool.query("SELECT before_json, after_json FROM employee_admin_audit WHERE employee_uid = ? AND action = 'update' ORDER BY id", [person.employeeUid]);
    assert.equal(audit.length, 3);
    assert.deepEqual(JSON.parse(audit[0].after_json), { role: 'executive', organizationGrantAdded: true });
    assert.deepEqual(JSON.parse(audit[1].before_json), { role: 'executive' });
    assert.equal(JSON.parse(audit[2].after_json).organizationGrantAdded, false);

    await pool.query("UPDATE employees SET role = 'admin' WHERE employee_uid = ?", [person.employeeUid]);
    await assert.rejects(service.update(admin, person.employeeUid, { role: 'user' }), (e) => e.status === 409 && e.code === 'EMPLOYEE_ROLE_PROTECTED');
  });

  await t.test('attendanceExempt: counted by default, set and cleared with one audit row each', async () => {
    const person = await service.create(admin, body(7));
    created.push(person.employeeUid);
    const flag = async () => (await repositories.employees.list()).find((p) => p.employeeUid === person.employeeUid).attendanceExempt;
    assert.equal(await flag(), false);
    assert.deepEqual((await service.update(admin, person.employeeUid, { attendanceExempt: true })).changed, ['attendanceExempt']);
    assert.equal(await flag(), true);
    assert.equal((await repositories.employees.findByUid(person.employeeUid)).attendanceExempt, true);
    assert.deepEqual((await service.update(admin, person.employeeUid, { attendanceExempt: true })).changed, []);
    await service.update(admin, person.employeeUid, { attendanceExempt: false });
    assert.equal(await flag(), false);
    const [audit] = await pool.query("SELECT id FROM employee_admin_audit WHERE employee_uid = ? AND action = 'update'", [person.employeeUid]);
    assert.equal(audit.length, 2);
  });

  await t.test('endDate closes the account, ends open sessions, and can be cleared again', async () => {
    const person = await service.create(admin, body(8));
    created.push(person.employeeUid);
    t.after(() => pool.query('DELETE FROM refresh_tokens WHERE employee_uid = ?', [person.employeeUid]).catch(() => {}));
    await repositories.refreshTokens.save({ token: randomUUID(), employeeUid: person.employeeUid, expiresAt: new Date(Date.now() + 86400000).toISOString() });
    const open = async () => (await pool.query('SELECT COUNT(*) AS n FROM refresh_tokens WHERE employee_uid = ? AND revoked_at IS NULL', [person.employeeUid]))[0][0].n;
    assert.equal(await open(), 1);

    await pool.query("INSERT INTO leave_approval_committee (org_unit_code, role_code, employee_uid, updated_by_uid, created_at, updated_at) VALUES (?, 'section_checker', ?, ?, NOW(), NOW())", [`T${tag}`, person.employeeUid, admin.employeeUid]);
    t.after(() => pool.query('DELETE FROM leave_approval_committee WHERE org_unit_code = ?', [`T${tag}`]).catch(() => {}));
    await assert.rejects(service.update(admin, person.employeeUid, { endDate: '2026-11-30' }), (e) => e.status === 409 && e.code === 'EMPLOYEE_HOLDS_SEAT');
    assert.equal(await open(), 1, 'a refused close changes nothing');
    await pool.query('DELETE FROM leave_approval_committee WHERE org_unit_code = ?', [`T${tag}`]);

    await service.update(admin, person.employeeUid, { endDate: '2026-11-30' });
    const closed = await repositories.employees.findByUid(person.employeeUid);
    assert.deepEqual([closed.status, closed.endDate], ['resigned', '2026-11-30']);
    assert.equal((await repositories.employees.findByEmployeeId(person.employeeId)).endDate, '2026-11-30');
    assert.equal(await open(), 0);
    assert.deepEqual((await service.update(admin, person.employeeUid, { endDate: '2026-11-30' })).changed, []);
    await service.update(admin, person.employeeUid, { endDate: null });
    const reopened = await repositories.employees.findByUid(person.employeeUid);
    assert.deepEqual([reopened.status, reopened.endDate], ['active', null]);
    const [audit] = await pool.query("SELECT before_json, after_json FROM employee_admin_audit WHERE employee_uid = ? AND action = 'update' ORDER BY id", [person.employeeUid]);
    assert.deepEqual(audit.map((a) => JSON.parse(a.after_json)), [{ endDate: '2026-11-30', status: 'resigned' }, { endDate: null, status: 'active' }]);
  });

  await t.test('the personnel import records a role change with its operator', async () => {
    const person = await service.create(admin, body(6));
    created.push(person.employeeUid);
    const fields = { titleTh: null, firstNameTh: 'ทดสอบ', lastNameTh: 'ผู้บริหาร6', position: null, department: 'สำนักวิจัยฯ', employeeType: 'university', status: 'active', role: 'admin' };
    assert.equal(await repositories.employees.updateProfile(person.employeeUid, fields, admin.employeeUid), true);
    const [audit] = await pool.query("SELECT before_json, after_json FROM employee_admin_audit WHERE employee_uid = ? AND action = 'update'", [person.employeeUid]);
    assert.deepEqual(JSON.parse(audit[0].before_json), { role: 'user' });
    assert.deepEqual(JSON.parse(audit[0].after_json), { role: 'admin', source: 'profile_import' });
    assert.equal(await repositories.employees.updateProfile(person.employeeUid, fields, admin.employeeUid), true);
    const [again] = await pool.query("SELECT id FROM employee_admin_audit WHERE employee_uid = ? AND action = 'update'", [person.employeeUid]);
    assert.equal(again.length, 1, 'an unchanged role writes no audit row');
    assert.equal(await repositories.employees.updateProfile(randomUUID(), fields, admin.employeeUid), false);
  });
});

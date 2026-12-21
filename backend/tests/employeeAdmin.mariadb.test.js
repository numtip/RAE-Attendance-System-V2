/**
 * Owner adds/edits people on the REAL MariaDB schema (migrations 002 + 033 + 040): the row, its audit row and the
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
});

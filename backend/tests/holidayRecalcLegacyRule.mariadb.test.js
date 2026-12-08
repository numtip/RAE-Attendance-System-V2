// Synthetic records only; requires a disposable migrated database (RUN_MARIADB_TESTS=1).
//
// Holiday recalculation and rows stored under the OLD rule (AR-0001): a lone afternoon scan was stored there as a
// check-in. Recalculation must not stamp such a row AR-0001-R1 (that would claim a rule that never chose its
// times). It keeps the old rule version; a row that R1 itself derived is still recalculated as R1.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const { getPool, closePool } = require('../src/db/pool');
const { createMariaDbRepositories } = require('../src/repositories/mariadbRepositories');
const { createHolidayManagementService } = require('../src/services/holidayManagementService');

test('holiday recalculation keeps a legacy-rule row on its rule version and still recalculates R1 rows', { skip: process.env.RUN_MARIADB_TESTS !== '1' }, async (t) => {
  const config = require('../src/config');
  const pool = getPool(config.database);
  const repositories = createMariaDbRepositories();
  const container = { config, repositories, dataSource: 'mariadb' };
  const uid = randomUUID();
  const tag = uid.slice(0, 8);
  const auth = { employeeUid: uid, role: 'EXECUTIVE' };
  const holidays = createHolidayManagementService(container, async () => {});
  const LEGACY_DAY = '2026-11-17'; // Tuesday; legacy row: a lone 16:40 scan stored as the check-in
  const R1_DAY = '2026-11-18'; // Wednesday; row derived under R1
  const holidayIds = [];

  t.after(async () => {
    for (const id of holidayIds) await pool.query('DELETE FROM attendance_holiday WHERE id=?', [id]).catch(() => {});
    await pool.query('DELETE FROM daily_attendance WHERE employee_uid=?', [uid]);
    await pool.query('DELETE FROM monthly_summary WHERE employee_uid=?', [uid]);
    await pool.query('DELETE FROM authorization_grants WHERE employee_uid=?', [uid]);
    await pool.query('DELETE FROM employees WHERE employee_uid=?', [uid]);
    await closePool();
  });

  await pool.query(`INSERT INTO employees (employee_uid, employee_id, first_name_th, last_name_th, email, department,
    employee_type, status, role, login_attempts, created_at, updated_at)
    VALUES (?, ?, 'Test', 'Person', ?, 'Test', 'university', 'active', 'executive', 0, NOW(), NOW())`, [uid, `L${tag}`, `${tag}@example.invalid`]);
  await pool.query("INSERT INTO authorization_grants (employee_uid,role,scope_type,created_at,updated_at) VALUES (?,'EXECUTIVE','organization',NOW(),NOW())", [uid]);
  const insertDay = (date, checkIn, checkOut, status, late, version) => pool.query(
    `INSERT INTO daily_attendance (employee_uid, date, check_in, check_out, is_late, late_minutes, early_minutes, work_duration, is_leave,
       status, source_system, rule_version_code, computation_status, day_classification, source_event_count, calculated_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, 'FACESCAN', ?, 'calculated', 'workday', 1, UTC_TIMESTAMP(), NOW(), NOW())`,
    [uid, date, checkIn && new Date(`${date}T${checkIn}:00+07:00`), checkOut && new Date(`${date}T${checkOut}:00+07:00`), late > 0 ? 1 : 0, late, status, version],
  );
  await insertDay(LEGACY_DAY, '16:40', null, 'late', 490, 'AR-0001');
  await insertDay(R1_DAY, '08:20', '16:35', 'present', 0, 'AR-0001-R1');

  const row = async (date) => (await pool.query(
    'SELECT status, late_minutes, rule_version_code, day_classification FROM daily_attendance WHERE employee_uid=? AND date=?', [uid, date]))[0][0];
  const addHoliday = async (date, name) => {
    await holidays.change(auth, null, { date, name, status: 'approved', sourceReference: 'https://example.invalid/notice' });
    const id = (await holidays.list(auth, 2026)).find((item) => item.name === name).id;
    holidayIds.push(id);
    return id;
  };

  // The date becomes a day off: both rows become holiday, and each keeps its own rule version.
  const legacyHoliday = await addHoliday(LEGACY_DAY, `Synthetic legacy ${tag}`);
  const r1Holiday = await addHoliday(R1_DAY, `Synthetic r1 ${tag}`);
  assert.deepEqual(await row(LEGACY_DAY), { status: 'holiday', late_minutes: 0, rule_version_code: 'AR-0001', day_classification: 'holiday' });
  assert.equal((await row(R1_DAY)).rule_version_code, 'AR-0001-R1');

  // The holiday is withdrawn: the legacy row is recalculated as it always was, from its stored times, and is
  // STILL labelled with the old rule. (Before this change it came back stamped AR-0001-R1.)
  const removeLegacy = await holidays.change(auth, legacyHoliday, {}, true);
  holidayIds.splice(holidayIds.indexOf(legacyHoliday), 1);
  assert.deepEqual(await row(LEGACY_DAY), { status: 'late', late_minutes: 490, rule_version_code: 'AR-0001', day_classification: 'workday' });
  assert.equal(removeLegacy.legacyRowsKeptOnOldRule, 1);

  // An R1 row is recalculated as R1.
  const removeR1 = await holidays.change(auth, r1Holiday, {}, true);
  holidayIds.splice(holidayIds.indexOf(r1Holiday), 1);
  assert.deepEqual(await row(R1_DAY), { status: 'present', late_minutes: 0, rule_version_code: 'AR-0001-R1', day_classification: 'workday' });
  assert.equal(removeR1.legacyRowsKeptOnOldRule, 0);
});

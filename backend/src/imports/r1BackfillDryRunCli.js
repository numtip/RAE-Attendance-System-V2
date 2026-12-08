/**
 * `npm run attendance:r1-dry-run -- <CE year>` — READ-ONLY plan for the AR-0001 -> AR-0001-R1 backfill.
 *
 * It reads stored days, raw scans and approved leave, and prints totals only (no names, no codes, no dates of a
 * person). The session is put in READ ONLY transaction mode, so even a bug cannot write: the database refuses.
 * There is deliberately no apply mode here; the apply step needs its own approval (docs/AR-0001-R1_BACKFILL_PLAN.md).
 */
const { planR1Backfill } = require('../services/r1BackfillPlan');
const { bangkokToday } = require('../domain/attendanceRuleEngine');

const SELECT_ONLY = /^\s*(select|set session transaction read only|start transaction read only|rollback)\b/i;

async function runR1DryRun(argv, { pool, now = new Date() } = {}) {
  const [year, ...rest] = argv;
  if (!/^\d{4}$/.test(year || '') || rest.length > 0) throw new Error('usage: r1BackfillDryRunCli.js <CE year>');
  const connection = await pool.getConnection();
  const query = async (sql, params) => {
    if (!SELECT_ONLY.test(sql)) throw new Error('the dry run only reads');
    const [rows] = await connection.query(sql, params);
    return rows;
  };
  try {
    await query('SET SESSION TRANSACTION READ ONLY');
    await query('START TRANSACTION READ ONLY');
    const from = `${year}-01-01`;
    const to = `${year}-12-31`;
    const rows = (await query(
      `SELECT employee_uid, DATE_FORMAT(date, '%Y-%m-%d') AS date,
              DATE_FORMAT(DATE_ADD(check_in, INTERVAL 7 HOUR), '%H:%i') AS check_in,
              DATE_FORMAT(DATE_ADD(check_out, INTERVAL 7 HOUR), '%H:%i') AS check_out,
              late_minutes, early_minutes, status, source_system, rule_version_code
         FROM daily_attendance WHERE date BETWEEN ? AND ?`, [from, to],
    )).map((r) => ({
      employeeUid: r.employee_uid, date: r.date, checkIn: r.check_in, checkOut: r.check_out, lateMinutes: r.late_minutes,
      earlyMinutes: r.early_minutes, status: r.status, sourceSystem: r.source_system, ruleVersionCode: r.rule_version_code,
    }));
    const scansByDay = new Map();
    for (const e of await query(
      `SELECT employee_uid, DATE_FORMAT(event_time, '%Y-%m-%d') AS d, DATE_FORMAT(event_time, '%H:%i') AS t
         FROM attendance_events WHERE event_time >= ? AND event_time < DATE_ADD(?, INTERVAL 1 DAY)`, [from, to],
    )) {
      const key = `${e.employee_uid}|${e.d}`;
      if (!scansByDay.has(key)) scansByDay.set(key, []);
      scansByDay.get(key).push(e.t);
    }
    const leavePartsByDay = new Map();
    for (const l of await query(
      `SELECT employee_uid, DATE_FORMAT(leave_date, '%Y-%m-%d') AS d, day_part FROM employee_leave_record
        WHERE leave_date BETWEEN ? AND ? AND approval_status = 'approved' AND review_status <> 'needs_review'`, [from, to],
    )) {
      const key = `${l.employee_uid}|${l.d}`;
      if (!leavePartsByDay.has(key)) leavePartsByDay.set(key, []);
      leavePartsByDay.get(key).push(l.day_part);
    }
    const holidays = new Set((await query(
      "SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS d FROM attendance_holiday WHERE status = 'approved'",
    )).map((r) => r.d));
    const plan = planR1Backfill({ rows, scansByDay, leavePartsByDay, holidays, today: bangkokToday(now) });
    await query('ROLLBACK');
    return { mode: 'dry-run', year: Number(year), written: false, ...plan };
  } finally {
    connection.release();
  }
}

module.exports = { runR1DryRun };

if (require.main === module) {
  const { getPool, closePool } = require('../db/pool');
  (async () => {
    try {
      console.log(JSON.stringify(await runR1DryRun(process.argv.slice(2), { pool: getPool() }), null, 2));
    } catch (error) {
      console.error(JSON.stringify({ failed: error?.code || error?.message || 'Error' }));
      process.exitCode = 1;
    } finally { await closePool(); }
  })();
}

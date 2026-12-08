/** The backfill plan is read-only and totals-only. Synthetic data only. */
const assert = require('node:assert/strict');
const test = require('node:test');

const { planR1Backfill } = require('../src/services/r1BackfillPlan');
const { runR1DryRun } = require('../src/imports/r1BackfillDryRunCli');

const row = (over = {}) => ({
  employeeUid: 'u1', date: '2026-11-17', checkIn: '08:20', checkOut: '16:35', lateMinutes: 0, earlyMinutes: 0, status: 'present',
  sourceSystem: 'FACESCAN', ruleVersionCode: 'AR-0001', ...over,
});
const key = (uid, date) => `${uid}|${date}`;
const TODAY = '2026-12-08';

test('a lone afternoon scan stored as a late check-in is planned to become a check-out, not late', () => {
  const rows = [row({ checkIn: '16:40', checkOut: null, lateMinutes: 490, status: 'late' })];
  const plan = planR1Backfill({ rows, scansByDay: new Map([[key('u1', '2026-11-17'), ['16:40']]]), today: TODAY });
  assert.equal(plan.total.planned, 1);
  assert.equal(plan.total.changes.checkIn, 1);
  assert.equal(plan.total.changes.checkOut, 1);
  assert.equal(plan.total.changes.lateMinutes, 1);
  assert.equal(plan.total.lateDaysBefore, 1);
  assert.equal(plan.total.lateDaysAfter, 0);
  assert.equal(plan.total.missingCheckInAfter, 1);
  assert.deepEqual(Object.keys(plan.byMonth), ['2026-11']);
});

test('manual corrections, rows already on R1, and rows without raw scans are never planned', () => {
  const rows = [
    row({ employeeUid: 'm', sourceSystem: 'MANUAL_CORRECTION' }),
    row({ employeeUid: 'r', ruleVersionCode: 'AR-0001-R1' }),
    row({ employeeUid: 'n' }),
  ];
  const scansByDay = new Map([[key('m', '2026-11-17'), ['16:40']], [key('r', '2026-11-17'), ['16:40']]]);
  const plan = planR1Backfill({ rows, scansByDay, today: TODAY });
  assert.deepEqual(
    [plan.total.manualSkipped, plan.total.alreadyR1, plan.total.noRawScans, plan.total.planned],
    [1, 1, 1, 0],
  );
});

test('approved morning leave is honoured; a row that does not change is counted as unchanged', () => {
  const rows = [row({ employeeUid: 'a', checkIn: null, checkOut: '16:40' }), row({ employeeUid: 'b' })];
  const scansByDay = new Map([[key('a', '2026-11-17'), ['16:40']], [key('b', '2026-11-17'), ['08:20', '16:35']]]);
  const withLeave = planR1Backfill({ rows, scansByDay, leavePartsByDay: new Map([[key('a', '2026-11-17'), ['AM']]]), today: TODAY });
  assert.equal(withLeave.total.missingCheckInAfter, 0);
  assert.equal(withLeave.total.unchanged, 2);
  const without = planR1Backfill({ rows, scansByDay, today: TODAY });
  assert.equal(without.total.missingCheckInAfter, 1, 'leave that is not approved exempts nothing');
});

test('scans all outside the windows are planned as admin review; stray scans are counted', () => {
  const rows = [row({ employeeUid: 'x', checkIn: '12:41', checkOut: null, lateMinutes: 251, status: 'late' }), row({ employeeUid: 'y' })];
  const scansByDay = new Map([[key('x', '2026-11-17'), ['12:41']], [key('y', '2026-11-17'), ['08:20', '10:00', '16:35']]]);
  const plan = planR1Backfill({ rows, scansByDay, today: TODAY });
  assert.equal(plan.total.changes.toAdminReview, 1);
  assert.equal(plan.total.strayScanDays, 2);
});

test('the output carries totals only: no employee id and no date of a person', () => {
  const plan = planR1Backfill({ rows: [row({ employeeUid: 'secret-employee' })], scansByDay: new Map([[key('secret-employee', '2026-11-17'), ['08:20', '16:35']]]), today: TODAY });
  const text = JSON.stringify(plan);
  assert.ok(!text.includes('secret-employee'));
  assert.ok(!text.includes('2026-11-17'));
});

test('the dry run opens a READ ONLY transaction and refuses anything that is not a SELECT', async () => {
  const seen = [];
  const connection = {
    async query(sql) { seen.push(sql.replace(/\s+/g, ' ').trim().slice(0, 40)); return [[]]; },
    release() {},
  };
  const result = await runR1DryRun(['2026'], { pool: { async getConnection() { return connection; } }, now: new Date('2026-12-08T03:00:00Z') });
  assert.equal(result.written, false);
  assert.equal(seen[0], 'SET SESSION TRANSACTION READ ONLY');
  assert.equal(seen[1], 'START TRANSACTION READ ONLY');
  assert.ok(seen.slice(2, -1).every((sql) => /^SELECT/i.test(sql)));
  assert.equal(seen[seen.length - 1], 'ROLLBACK');
  await assert.rejects(() => runR1DryRun(['2026', '--apply'], { pool: {} }), /usage/);
});

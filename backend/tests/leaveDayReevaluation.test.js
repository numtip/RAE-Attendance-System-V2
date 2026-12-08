/**
 * A leave decision (approve, reject, change of part) re-evaluates the affected attendance day from its RAW
 * scans, and never overwrites a manual correction. Synthetic data only.
 *
 * Before this change a leave decision only wrote the leave record: the attendance day kept whatever it was
 * derived as at import time, so approving morning leave later left a stale "missing check-in" on the day.
 */
const assert = require('node:assert/strict');
const test = require('node:test');

const { createFixtureRepositories } = require('../src/repositories/fixtureRepositories');
const { createAttendanceRecordService } = require('../src/services/attendanceRecordService');
const { createFacescanAttendanceIngestionService } = require('../src/services/facescanAttendanceIngestionService');
const { createLeaveReviewService } = require('../src/services/leaveReviewService');
const { createAttendanceService } = require('../src/services/attendanceService');

const adminUid = '11111111-1111-1111-1111-111111111111';
const staffUid = '22222222-2222-2222-2222-222222222222';
const exec = { role: 'EXECUTIVE', employeeUid: adminUid };
const DAY = '2026-11-16';
const NOW = new Date('2026-12-01T05:00:00Z');

let counter = 0;
const staged = (time, date = DAY) => {
  counter += 1;
  return {
    id: 700 + counter, importBatchUid: 'b1', sourceSystem: 'facescan_db', sourceEventKey: `lk-${counter}`, facescanId: 'fs-1',
    checkTime: `${date}T${time}:00`, checkType: null, verifyCode: null, sensorId: null, workCode: null,
    employeeUid: staffUid, resolutionStatus: 'resolved',
  };
};

async function build({ times = [], part = 'AM', approval = 'unverified' } = {}) {
  const repositories = createFixtureRepositories();
  repositories.authorization = {
    async grantsFor(uid) { return uid === adminUid ? [{ employeeUid: adminUid, role: 'EXECUTIVE', scopeType: 'organization' }] : []; },
    async uidsInOrgUnits() { return []; },
    async listMemberships() { return []; },
  };
  repositories.attendanceEvents.seedResolvedStaging(times.map((time) => staged(time)));
  await repositories.leaveRecords.insertIgnore([{
    employeeUid: staffUid, leaveDate: DAY, leaveType: 'personal', dayPart: part, dayFraction: 0.5, reviewStatus: 'candidate',
    reviewReason: null, sourceSystem: 'hip_daily_report_remark', sourcePeriod: '2026-11', sourceLine: 2,
  }]);
  const record = repositories.leaveRecords.records[0];
  if (approval !== 'unverified') record.approvalStatus = approval;
  const recordService = createAttendanceRecordService({ repositories });
  const derive = createFacescanAttendanceIngestionService({ repositories, recordService, clock: () => NOW });
  const review = createLeaveReviewService({
    repositories,
    dayReevaluator: (auth, uid, date) => derive.deriveDay(auth, uid, date),
  });
  const stored = async () => (await repositories.attendance.findForEmployee(staffUid)).find((row) => String(row.date).slice(0, 10) === DAY);
  const reasons = async () => JSON.parse((await stored()).reconciliation).reasons;
  return { repositories, derive, review, recordService, record, stored, reasons };
}

const decide = (review, record, extra = {}) => review.decide(exec, [{ recordUid: record.recordUid, action: 'approve', ...extra }]);

test('approving morning leave removes a stale missing check-in from the day', async () => {
  const { derive, review, record, reasons } = await build({ times: ['16:40'] });
  await derive.deriveDay(exec, staffUid, DAY); // imported while the leave was still awaiting confirmation
  assert.ok((await reasons()).includes('missing_check_in'));

  const result = await decide(review, record);
  assert.equal(result.results[0].attendance, 'recalculated');
  assert.ok(!(await reasons()).includes('missing_check_in'), 'the day was re-evaluated, not left as imported');
});

test('approving morning leave re-reads the raw scans: a 13:01 arrival becomes a check-in, one minute late', async () => {
  const { derive, review, record, stored } = await build({ times: ['13:01', '16:40'] });
  await derive.deriveDay(exec, staffUid, DAY);
  assert.equal((await stored()).checkIn, null, 'before approval 13:01 is a stray scan, not a check-in');

  await decide(review, record);
  const day = await stored();
  assert.ok(day.checkIn instanceof Date);
  assert.equal(day.lateMinutes, 1);
  assert.equal(day.status, 'late');
});

test('before this change (no re-evaluator wired) the decision left the day exactly as imported', async () => {
  const { repositories, derive, record, reasons } = await build({ times: ['16:40'] });
  await derive.deriveDay(exec, staffUid, DAY);
  const legacyReview = createLeaveReviewService({ repositories }); // how the service was wired until now
  const result = await legacyReview.decide(exec, [{ recordUid: record.recordUid, action: 'approve' }]);
  assert.equal(result.results[0].attendance, 'not_configured');
  assert.ok((await reasons()).includes('missing_check_in'), 'the day is stale although the leave is approved');
});

test('rejecting an approved leave takes the exemption away again', async () => {
  const { derive, review, record, reasons } = await build({ times: ['16:40'], approval: 'approved' });
  await derive.deriveDay(exec, staffUid, DAY);
  assert.ok(!(await reasons()).includes('missing_check_in'));

  const result = await review.decide(exec, [{ recordUid: record.recordUid, action: 'reject' }]);
  assert.equal(result.results[0].attendance, 'recalculated');
  assert.ok((await reasons()).includes('missing_check_in'));
});

test('changing the part (morning to afternoon) re-evaluates the day with the new part', async () => {
  const { derive, review, record, reasons } = await build({ times: ['16:40'], part: 'AM', approval: 'approved' });
  await derive.deriveDay(exec, staffUid, DAY);
  assert.ok(!(await reasons()).includes('missing_check_in'));

  await decide(review, record, { dayPart: 'PM' });
  const after = await reasons();
  assert.ok(after.includes('missing_check_in'), 'afternoon leave does not explain a missing check-in');
  assert.ok(!after.includes('missing_check_out'));
});

test('a manual correction is never overwritten by a leave decision', async () => {
  const { review, record, recordService, stored, repositories } = await build({ times: ['16:40'] });
  await recordService.recordDay(exec, staffUid, DAY, { checkIn: '08:25', checkOut: '16:35', note: 'corrected', source: 'MANUAL_CORRECTION' }, { sourceSystem: 'MANUAL_CORRECTION' });
  const before = JSON.stringify(await stored());

  const result = await decide(review, record);
  assert.equal(result.results[0].ok, true, 'the leave decision itself is saved');
  assert.equal(result.results[0].attendance, 'manual_protected');
  assert.equal(JSON.stringify(await stored()), before);
  assert.equal(repositories.leaveRecords.records[0].approvalStatus, 'approved');
});

test('a day without scans is not created by a leave decision; a decision with no effect on the day leaves it alone', async () => {
  const none = await build({ times: [] });
  assert.equal((await decide(none.review, none.record)).results[0].attendance, 'no_scans');
  assert.equal(await none.stored(), undefined);

  const settled = await build({ times: ['16:40'], approval: 'approved' });
  await settled.derive.deriveDay(exec, staffUid, DAY);
  const again = await decide(settled.review, settled.record, { leaveType: 'sick' }); // only the leave type changes
  assert.equal(again.results[0].attendance, 'unchanged');
});

test('the daily list shows missing check-in next to late, and approved leave clears it', async () => {
  const { repositories, derive, review, record } = await build({ times: ['16:40'] });
  await derive.deriveDay(exec, staffUid, DAY);
  const attendance = createAttendanceService({ repositories, clock: () => NOW });

  const [before] = await attendance.daily(exec, DAY);
  assert.equal(before.missingCheckIn, true);
  assert.equal(before.missingCheckOut, false);
  assert.equal(Number(before.isLate), 0, 'a missing check-in is not late');
  assert.equal(before.adminReview, false);

  await decide(review, record);
  const [after] = await attendance.daily(exec, DAY);
  assert.equal(after.missingCheckIn, false);
});

test('the daily list flags a day held for admin review', async () => {
  const { repositories, derive } = await build({ times: ['12:41'], part: 'PM' });
  await derive.deriveDay(exec, staffUid, DAY);
  const [row] = await createAttendanceService({ repositories, clock: () => NOW }).daily(exec, DAY);
  assert.equal(row.adminReview, true);
  assert.equal(row.missingCheckIn, false, 'it is reviewed by a person, not reported as a missing punch');
});

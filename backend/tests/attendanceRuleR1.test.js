/**
 * AR-0001-R1 — which scan is the check-in, and what a missing punch means. Synthetic data only.
 *
 * Covers the owner's decisions one by one: the 12:00 cut-off, a source-given in/out first, scans within
 * 5 minutes as one, first/last for two or more scans, the check-out judged only after the day closes,
 * missing check-in kept apart from late, approved morning / afternoon leave, unapproved leave giving no
 * exemption, days off, days with no scan, and manual corrections that a re-derive must not overwrite.
 */
const assert = require('node:assert/strict');
const test = require('node:test');

const { classifyScans } = require('../src/domain/scanClassification');
const engine = require('../src/domain/attendanceRuleEngine');
const { createFixtureRepositories } = require('../src/repositories/fixtureRepositories');
const { createAttendanceRecordService, approvedLeaveParts } = require('../src/services/attendanceRecordService');
const { createFacescanAttendanceIngestionService } = require('../src/services/facescanAttendanceIngestionService');
const { createAttendanceAnalyticsService } = require('../src/services/attendanceAnalyticsService');

const scans = (...times) => times.map((time) => (Array.isArray(time) ? { time: time[0], type: time[1] } : { time }));

// ---------------------------------------------------------------- classification (HIP Daytime windows)

test('check-in is the earliest scan in 05:00-12:00; check-out the latest scan in 14:00-23:30', () => {
  const day = classifyScans(scans('08:20', '10:00', '16:35', '17:10'));
  assert.equal(day.checkIn, '08:20');
  assert.equal(day.checkOut, '17:10');
  assert.deepEqual(day.unassigned, ['10:00', '16:35'], 'the other scans stay raw and are listed, assigned to neither');
  assert.equal(day.basis, 'windows');
});

test('window edges are inclusive: 05:00 and 12:00 check in, 14:00 and 23:30 check out', () => {
  assert.equal(classifyScans(scans('05:00')).checkIn, '05:00');
  assert.equal(classifyScans(scans('12:00')).checkIn, '12:00');
  assert.equal(classifyScans(scans('14:00')).checkOut, '14:00');
  assert.equal(classifyScans(scans('23:30')).checkOut, '23:30');
});

test('a scan one minute outside a window is assigned to neither', () => {
  for (const time of ['04:59', '12:01', '13:59', '23:31']) {
    const day = classifyScans(scans(time));
    assert.equal(day.checkIn, null, time);
    assert.equal(day.checkOut, null, time);
    assert.deepEqual(day.unassigned, [time]);
  }
});

test('a lone afternoon scan is a check-out, never a late check-in', () => {
  const day = classifyScans(scans('16:40'));
  assert.deepEqual([day.checkIn, day.checkOut, day.unassigned], [null, '16:40', []]);
});

test('the same minute twice is one scan, not a scan to review; the scan type a source states is ignored', () => {
  const dup = classifyScans([{ time: '16:40', type: 'in' }, { time: '16:40', type: 'out' }]);
  assert.deepEqual([dup.checkIn, dup.checkOut, dup.unassigned], [null, '16:40', []]);
  const typedWrong = classifyScans([{ time: '16:40', type: 'in' }]);
  assert.deepEqual([typedWrong.checkIn, typedWrong.checkOut], [null, '16:40'], 'a typed "in" at 16:40 is still a check-out');
  assert.equal(classifyScans([{ time: '08:20', type: 'out' }]).checkIn, '08:20');
  assert.equal(classifyScans(scans('08:20', '08:24')).checkIn, '08:20', 'there is no 5-minute merge: the earliest wins, the rest is listed');
  assert.deepEqual(classifyScans(scans('08:20', '08:24')).unassigned, ['08:24']);
});

test('approved morning leave: the check-in is the earliest scan before 14:00', () => {
  const day = classifyScans(scans('12:41', '16:41'), { morningLeave: true });
  assert.deepEqual([day.checkIn, day.checkOut, day.unassigned], ['12:41', '16:41', []]);
  assert.equal(classifyScans(scans('13:59'), { morningLeave: true }).checkIn, '13:59');
  const at1400 = classifyScans(scans('14:00'), { morningLeave: true });
  assert.deepEqual([at1400.checkIn, at1400.checkOut], [null, '14:00'], '14:00 is already the check-out window');
  assert.equal(classifyScans(scans('04:59'), { morningLeave: true }).checkIn, null, 'the 05:00 lower bound still holds');
  // Without morning leave the same afternoon arrival is not a check-in.
  assert.equal(classifyScans(scans('12:41', '16:41')).checkIn, null);
});

test('no scans at all: nothing assigned, nothing listed', () => {
  assert.deepEqual(classifyScans([]), { checkIn: null, checkOut: null, scanCount: 0, unassigned: [], basis: 'none' });
});

// ---------------------------------------------------------------- the engine

const CLOSED = { today: '2026-12-01' }; // every 2026-11 date below is a closed day
const MON = '2026-11-16';

test('an afternoon-only day is not late; the missing check-in is reported apart from late', () => {
  const day = engine.evaluateDay({ date: MON, checkIn: null, checkOut: '16:40' }, CLOSED);
  assert.equal(day.lateMinutes, 0);
  assert.equal(day.status, engine.STATUS.PRESENT);
  assert.ok(day.reasons.includes('missing_check_in'));
  assert.ok(!day.reasons.includes('late_after_work_start'));
  assert.deepEqual(
    engine.missingPunches({ checkIn: null, checkOut: '16:40', dayClosed: true }),
    { missingCheckIn: true, missingCheckOut: false },
  );
});

test('a morning-only day on a closed day is a missing check-out, and still late if after 08:30', () => {
  const day = engine.evaluateDay({ date: MON, checkIn: '08:45', checkOut: null }, CLOSED);
  assert.equal(day.status, engine.STATUS.LATE);
  assert.equal(day.lateMinutes, 15);
  assert.ok(day.reasons.includes('missing_check_out'));
  assert.equal(day.earlyLeaveMinutes, 0, 'no check-out, so no early leave');
});

test('check-in exactly 08:30 is not late; 08:31 is', () => {
  assert.equal(engine.evaluateDay({ date: MON, checkIn: '08:30', checkOut: '16:30' }, CLOSED).lateMinutes, 0);
  assert.equal(engine.evaluateDay({ date: MON, checkIn: '08:31', checkOut: '16:30' }, CLOSED).lateMinutes, 1);
});

test('the day in progress: late is judged now, the check-out and early leave wait for midnight', () => {
  const open = engine.evaluateDay({ date: MON, checkIn: '08:50', checkOut: '15:00' }, { today: MON });
  assert.equal(open.dayClosed, false);
  assert.equal(open.lateMinutes, 20);
  assert.equal(open.earlyLeaveMinutes, 0, 'a 15:00 scan today is not an early departure yet');
  assert.ok(open.reasons.includes('day_open'));
  assert.ok(!open.reasons.includes('missing_check_out'));
  assert.deepEqual(
    engine.missingPunches({ checkIn: '08:50', checkOut: null, dayClosed: false }),
    { missingCheckIn: false, missingCheckOut: false },
  );

  const closed = engine.evaluateDay({ date: MON, checkIn: '08:50', checkOut: '15:00' }, { today: '2026-11-17' });
  assert.equal(closed.dayClosed, true);
  assert.equal(closed.earlyLeaveMinutes, 90);
});

test('approved morning leave: lateness counts from 13:00 — on time at 13:00, late at 13:01', () => {
  const onTime = engine.evaluateDay({ date: MON, checkIn: '13:00', checkOut: '16:35', approvedLeaveParts: ['AM'] }, CLOSED);
  assert.equal(onTime.lateMinutes, 0);
  assert.equal(onTime.status, engine.STATUS.PRESENT);
  const late = engine.evaluateDay({ date: MON, checkIn: '13:01', checkOut: '16:35', approvedLeaveParts: ['AM'] }, CLOSED);
  assert.equal(late.lateMinutes, 1);
  assert.equal(late.status, engine.STATUS.LATE);
  // Without approved morning leave 13:01 is not a check-in at all (see the classification tests), and the
  // ordinary 08:30 line still applies to a morning arrival.
  assert.equal(engine.evaluateDay({ date: MON, checkIn: '08:31', checkOut: '16:35' }, CLOSED).lateMinutes, 1);
  // A morning scan on a morning-leave day is simply on time (the day starts at 13:00).
  assert.equal(engine.evaluateDay({ date: MON, checkIn: '08:50', checkOut: '16:35', approvedLeaveParts: ['AM'] }, CLOSED).lateMinutes, 0);
});

test('approved morning leave: no missing check-in; leave that is not approved changes nothing', () => {
  const day = engine.evaluateDay({ date: MON, checkIn: null, checkOut: '16:35', approvedLeaveParts: ['AM'] }, CLOSED);
  assert.ok(!day.reasons.includes('missing_check_in'));
  assert.deepEqual(
    engine.missingPunches({ checkIn: null, checkOut: '16:35', dayClosed: true, approvedLeaveParts: ['AM'] }),
    { missingCheckIn: false, missingCheckOut: false },
  );
  // The engine is only ever handed APPROVED parts; with none, the missing check-in is reported.
  assert.ok(engine.evaluateDay({ date: MON, checkIn: null, checkOut: '16:35' }, CLOSED).reasons.includes('missing_check_in'));
});

test('scans that are all outside both windows are admin review, not no data', () => {
  const review = engine.evaluateDay({ date: MON, checkIn: null, checkOut: null, unassignedScans: ['12:41'] }, CLOSED);
  assert.equal(review.status, engine.STATUS.ADMIN_REVIEW);
  assert.ok(review.reasons.includes('admin_review'));
  assert.equal(review.lateMinutes, 0);
  const none = engine.evaluateDay({ date: MON, checkIn: null, checkOut: null, unassignedScans: [] }, CLOSED);
  assert.equal(none.status, engine.STATUS.NO_DATA, 'a day with no scan keeps its behaviour');
  // A day that has a usable scan plus a stray one keeps its status and lists the stray one for review.
  const stray = engine.evaluateDay({ date: MON, checkIn: '08:20', checkOut: '16:35', unassignedScans: ['12:41'] }, CLOSED);
  assert.equal(stray.status, engine.STATUS.PRESENT);
  assert.ok(stray.reasons.includes('unassigned_scans'));
});

test('approved afternoon leave: no missing check-out and no early leave', () => {
  const day = engine.evaluateDay({ date: MON, checkIn: '08:20', checkOut: null, approvedLeaveParts: ['PM'] }, CLOSED);
  assert.ok(!day.reasons.includes('missing_check_out'));
  const leftAtNoon = engine.evaluateDay({ date: MON, checkIn: '08:20', checkOut: '12:05', approvedLeaveParts: ['PM'] }, CLOSED);
  assert.equal(leftAtNoon.earlyLeaveMinutes, 0);
  // The other half is not exempt: afternoon leave does not explain a missing check-in.
  assert.equal(
    engine.missingPunches({ checkIn: null, checkOut: '12:05', dayClosed: true, approvedLeaveParts: ['PM'] }).missingCheckIn,
    true,
  );
});

test('days off and days with no scan are never flagged (no-scan behaviour is unchanged)', () => {
  const sunday = engine.evaluateDay({ date: '2026-11-15', checkIn: null, checkOut: '16:40' }, CLOSED);
  assert.equal(sunday.status, engine.STATUS.HOLIDAY);
  assert.equal(sunday.reasons.includes('missing_check_in'), false);
  const holiday = engine.evaluateDay({ date: MON, checkIn: '08:50', checkOut: null }, { ...CLOSED, holiday: true });
  assert.equal(holiday.lateMinutes, 0);
  const none = engine.evaluateDay({ date: MON, checkIn: null, checkOut: null }, CLOSED);
  assert.equal(none.status, engine.STATUS.NO_DATA);
  assert.deepEqual(
    engine.missingPunches({ checkIn: null, checkOut: null, dayClosed: true }),
    { missingCheckIn: false, missingCheckOut: false },
  );
});

test('the rule version is AR-0001-R1', () => {
  assert.equal(engine.RULE_VERSION, 'AR-0001-R1');
  assert.equal(engine.evaluateDay({ date: MON, checkIn: '08:20', checkOut: '16:35' }, CLOSED).ruleVersion, 'AR-0001-R1');
});

// ---------------------------------------------------------------- leave approval

const staffUid = '22222222-2222-2222-2222-222222222222';
const adminUid = '11111111-1111-1111-1111-111111111111';
const exec = { role: 'EXECUTIVE', employeeUid: adminUid };

function leaveRecord(over = {}) {
  return {
    employeeUid: staffUid, leaveDate: MON, leaveType: 'personal', dayPart: 'AM', dayFraction: 0.5,
    reviewStatus: 'candidate', approvalStatus: 'approved', ...over,
  };
}

function build({ staging = [], leave = [], today = '2026-12-01' } = {}) {
  const repositories = createFixtureRepositories();
  repositories.authorization = {
    async grantsFor(uid) { return uid === adminUid ? [{ employeeUid: adminUid, role: 'EXECUTIVE', scopeType: 'organization' }] : []; },
    async uidsInOrgUnits() { return []; },
  };
  repositories.attendanceEvents.seedResolvedStaging(staging);
  repositories.leaveRecords.records.push(...leave);
  const recordService = createAttendanceRecordService({ repositories });
  const service = createFacescanAttendanceIngestionService({ repositories, recordService, clock: () => new Date(`${today}T05:00:00Z`) });
  return { repositories, service, recordService };
}

let counter = 0;
function staged(time, checkType = null, date = MON) {
  counter += 1;
  return {
    id: 900 + counter, importBatchUid: 'b1', sourceSystem: 'facescan_db', sourceEventKey: `k-${counter}`, facescanId: 'fs-1',
    checkTime: `${date}T${time}:00`, checkType, verifyCode: null, sensorId: null, workCode: null,
    employeeUid: staffUid, resolutionStatus: 'resolved',
  };
}

test('only an approved, non-review record exempts a missing punch; awaiting, rejected and needs_review do not', async () => {
  const { repositories } = build({
    leave: [
      leaveRecord({ dayPart: 'AM', approvalStatus: 'approved' }),
      leaveRecord({ dayPart: 'PM', approvalStatus: 'unverified' }),
      leaveRecord({ dayPart: 'FULL', approvalStatus: 'rejected' }),
      leaveRecord({ dayPart: 'UNKNOWN', reviewStatus: 'needs_review', approvalStatus: 'unverified' }),
    ],
  });
  assert.deepEqual(await approvedLeaveParts(repositories, staffUid, MON), ['AM']);
  assert.deepEqual(await approvedLeaveParts(repositories, staffUid, '2026-11-17'), []);
});

test('derive: an afternoon-only day stores no check-in and is not late', async () => {
  const { service } = build({ staging: [staged('16:40')] });
  const result = await service.deriveDay(exec, staffUid, MON);
  assert.equal(result.checkIn, null);
  assert.equal(result.checkOut, '16:40');
  assert.equal(result.isLate, false);
  assert.equal(result.lateMinutes, 0);
  assert.ok(result.reasons.includes('missing_check_in'));
  assert.equal(result.ruleVersionCode, 'AR-0001-R1');
});

test('derive: the scan type a source states does not decide; the window does', async () => {
  const typed = build({ staging: [staged('16:40', 'in')] });
  const result = await typed.service.deriveDay(exec, staffUid, MON);
  assert.deepEqual([result.checkIn, result.checkOut], [null, '16:40']);
});

test('derive: approved morning leave — 13:00 is on time, 13:01 is one minute late, never a missing check-in', async () => {
  const at1300 = build({ staging: [staged('13:00'), staged('16:40')], leave: [leaveRecord({ dayPart: 'AM' })] });
  const onTime = await at1300.service.deriveDay(exec, staffUid, MON);
  assert.deepEqual([onTime.checkIn, onTime.checkOut, onTime.lateMinutes], ['13:00', '16:40', 0]);
  assert.ok(!onTime.reasons.includes('missing_check_in'));

  const at1301 = build({ staging: [staged('13:01'), staged('16:40')], leave: [leaveRecord({ dayPart: 'AM' })] });
  const late = await at1301.service.deriveDay(exec, staffUid, MON);
  assert.deepEqual([late.checkIn, late.lateMinutes, late.status], ['13:01', 1, 'late']);

  // Unapproved ("awaiting confirmation") morning leave gives nothing: 13:01 is no check-in, the day misses it.
  const awaiting = build({ staging: [staged('13:01'), staged('16:40')], leave: [leaveRecord({ dayPart: 'AM', approvalStatus: 'unverified' })] });
  const none = await awaiting.service.deriveDay(exec, staffUid, MON);
  assert.equal(none.checkIn, null);
  assert.ok(none.reasons.includes('missing_check_in'));
  assert.deepEqual(none.unassignedScans, ['13:01']);
});

test('derive: scans all outside the windows are stored as admin review (insufficient_data), not no_data', async () => {
  const { repositories, service } = build({ staging: [staged('12:41')] });
  const result = await service.deriveDay(exec, staffUid, MON);
  assert.equal(result.computationStatus, 'insufficient_data');
  assert.ok(result.reasons.includes('admin_review'));
  assert.deepEqual(result.unassignedScans, ['12:41']);
  const stored = (await repositories.attendance.findForEmployee(staffUid)).find((row) => String(row.date).slice(0, 10) === MON);
  assert.equal(stored.status, 'pending');
  assert.equal(stored.isLate, 0);
  assert.deepEqual(JSON.parse(stored.reconciliation).unassignedScans, ['12:41'], 'the raw times are kept for the reviewer');
});

test('derive: a day with no resolved scan is still refused, never stored', async () => {
  const { service } = build({ staging: [] });
  await assert.rejects(() => service.deriveDay(exec, staffUid, MON), (error) => error.code === 'NO_FACESCAN_EVENTS');
});

test('derive: today is an open day — nothing about the check-out is judged yet', async () => {
  const { service } = build({ staging: [staged('08:50'), staged('15:00')], today: MON });
  const result = await service.deriveDay(exec, staffUid, MON);
  assert.equal(result.lateMinutes, 20);
  assert.equal(result.earlyMinutes, 0);
  assert.ok(result.reasons.includes('day_open'));
});

test('derive: a manual correction is preserved, never overwritten by a scan-derived day', async () => {
  const { repositories, service, recordService } = build({ staging: [staged('16:40')] });
  await recordService.recordDay(exec, staffUid, MON, { checkIn: '08:25', checkOut: '16:35', note: 'corrected', source: 'MANUAL_CORRECTION' }, { sourceSystem: 'MANUAL_CORRECTION' });
  await assert.rejects(
    () => service.deriveDay(exec, staffUid, MON),
    (error) => error.status === 409 && error.code === 'MANUAL_ATTENDANCE_PROTECTED',
  );
  const stored = (await repositories.attendance.findForEmployee(staffUid)).find((row) => String(row.date).slice(0, 10) === MON);
  assert.equal(stored.sourceSystem, 'MANUAL_CORRECTION');
  assert.ok(stored.checkIn instanceof Date && stored.checkOut instanceof Date, 'the manual times are untouched');
  assert.equal(stored.lateMinutes, 0);
});

// ---------------------------------------------------------------- the report counts

test('analytics: missing check-in / check-out are separate counts, never added to late, and approved leave is subtracted', async () => {
  const A = 'aaaaaaaa-0000-0000-0000-000000000001';
  const at = (day, time) => new Date(`${day}T${time}:00+07:00`);
  const row = (date, over = {}) => ({
    employeeUid: A, date, status: 'present', computationStatus: 'calculated', dayClassification: 'workday',
    isLate: 0, lateMinutes: 0, earlyMinutes: 0, workDuration: 0, isLeave: 0, checkIn: at(date, '08:20'), checkOut: at(date, '16:35'), ...over,
  });
  const dayRows = [
    row('2026-11-02', { checkIn: null }), // missing check-in, no leave
    row('2026-11-03', { checkIn: null }), // missing check-in, approved morning leave
    row('2026-11-04', { checkOut: null }), // missing check-out, no leave
    row('2026-11-05', { checkOut: null }), // missing check-out, approved afternoon leave
    row('2026-11-06', { checkOut: null }), // missing check-out, afternoon leave NOT approved
    row('2026-11-09', { status: 'late', isLate: 1, lateMinutes: 10, checkIn: at('2026-11-09', '08:40') }),
  ];
  const leaveRecords = [
    leaveRecord({ employeeUid: A, leaveDate: '2026-11-03', dayPart: 'AM' }),
    leaveRecord({ employeeUid: A, leaveDate: '2026-11-05', dayPart: 'PM' }),
    leaveRecord({ employeeUid: A, leaveDate: '2026-11-06', dayPart: 'PM', approvalStatus: 'unverified' }),
  ];
  const repositories = {
    authorization: {
      async grantsFor(uid) { return uid === 'x' ? [{ employeeUid: 'x', role: 'EXECUTIVE', scopeType: 'organization' }] : []; },
      async uidsInOrgUnits() { return []; },
      async listMemberships() { return []; },
    },
    employees: { async list() { return [{ employeeUid: A, employeeId: '1001', firstNameTh: 'ก', lastNameTh: 'ข', status: 'active' }]; } },
    attendance: {
      async listForPeriod(start, end) { return dayRows.filter((r) => r.date >= start && r.date <= end); },
      async latestDailyDate() { return '2026-11-09'; },
    },
    leaveRecords: {
      async coveredPeriods() { return ['2026-11']; },
      async listBetween() { return leaveRecords; },
    },
  };
  const report = await createAttendanceAnalyticsService({ repositories, clock: () => new Date('2026-12-08T03:00:00Z') })
    .analytics({ role: 'executive', employeeUid: 'x' }, { year: '2026', month: '11' });
  assert.equal(report.totals.missingCheckInDays, 1);
  assert.equal(report.totals.missingCheckOutDays, 2);
  assert.equal(report.totals.lateArrivals, 1, 'a missing check-in is not added to the late column');
});

test('analytics: a day held for admin review is counted on its own, not as no data and not as attendance', async () => {
  const A = 'aaaaaaaa-0000-0000-0000-000000000001';
  const dayRows = [
    { employeeUid: A, date: '2026-11-02', status: 'pending', computationStatus: 'insufficient_data', dayClassification: 'workday', isLate: 0, lateMinutes: 0, earlyMinutes: 0, workDuration: 0, isLeave: 0, checkIn: null, checkOut: null },
    { employeeUid: A, date: '2026-11-03', status: 'pending', computationStatus: 'no_data', dayClassification: 'workday', isLate: 0, lateMinutes: 0, earlyMinutes: 0, workDuration: 0, isLeave: 0, checkIn: null, checkOut: null },
  ];
  const repositories = {
    authorization: {
      async grantsFor(uid) { return uid === 'x' ? [{ employeeUid: 'x', role: 'EXECUTIVE', scopeType: 'organization' }] : []; },
      async uidsInOrgUnits() { return []; },
      async listMemberships() { return []; },
    },
    employees: { async list() { return [{ employeeUid: A, employeeId: '1001', firstNameTh: 'ก', lastNameTh: 'ข', status: 'active' }]; } },
    attendance: {
      async listForPeriod() { return dayRows; },
      async latestDailyDate() { return '2026-11-03'; },
    },
  };
  const report = await createAttendanceAnalyticsService({ repositories, clock: () => new Date('2026-12-08T03:00:00Z') })
    .analytics({ role: 'executive', employeeUid: 'x' }, { year: '2026', month: '11' });
  assert.equal(report.totals.adminReviewDays, 1);
  assert.equal(report.totals.noDataDays, 1);
  assert.equal(report.totals.calculatedDays, 0);
});

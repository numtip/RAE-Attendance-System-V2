const assert = require('node:assert/strict');
const test = require('node:test');

const { createLeaveRequestService } = require('../src/services/leaveRequestService');
const { LeaveRecordRepository } = require('../src/repositories/leaveRecordRepository');
const { LeaveRequestRepository } = require('../src/repositories/leaveRequestRepository');

const EMP = 'aaaaaaaa-0000-0000-0000-000000000001';
const OTHER = 'bbbbbbbb-0000-0000-0000-000000000002';
const MGR = 'cccccccc-0000-0000-0000-000000000003';
const EX1 = 'dddddddd-0000-0000-0000-000000000004';
const EX2 = 'eeeeeeee-0000-0000-0000-000000000005';
const as = (role, employeeUid) => ({ role, employeeUid });
const emp = as('user', EMP);
const mgr = as('manager', MGR);
const ex1 = as('executive', EX1);
const ex2 = as('executive', EX2);
const NOW = () => new Date('2026-03-02T03:00:00Z'); // Monday 2026-03-02, 10:00 in Bangkok

function setup({ holidays = [], reevaluate } = {}) {
  const leaveRecords = new LeaveRecordRepository();
  const leaveRequests = new LeaveRequestRepository(leaveRecords);
  const people = [EMP, OTHER, MGR, EX1, EX2].map((employeeUid, i) => ({ employeeUid, employeeId: `10${i}`, firstNameTh: `ชื่อ${i}`, lastNameTh: 'ทดสอบ' }));
  const repositories = {
    leaveRecords, leaveRequests,
    employees: { async list() { return people; } },
    attendanceHolidays: { async listApproved() { return holidays.map((date) => ({ date })); } },
    authorization: {
      async grantsFor(uid) {
        if (uid === EX1 || uid === EX2) return [{ employeeUid: uid, role: 'EXECUTIVE', scopeType: 'organization' }];
        if (uid === MGR) return [{ employeeUid: MGR, role: 'MANAGER', scopeType: 'org_unit', orgUnitCode: 'U1' }];
        return [];
      },
      async uidsInOrgUnits() { return [EMP]; }, // the manager's unit contains EMP only
    },
  };
  const reevaluated = [];
  const service = createLeaveRequestService({
    repositories, now: NOW,
    dayReevaluator: reevaluate || (async (_a, uid, date) => { reevaluated.push(`${uid}|${date}`); }),
  });
  return { service, repositories, leaveRecords, leaveRequests, reevaluated };
}
const week = { leaveType: 'sick', startDate: '2026-03-03', endDate: '2026-03-05', reason: 'ไข้หวัด' }; // Tue–Thu

test('submit counts working days only and starts at the checker stage', async () => {
  const { service } = setup({ holidays: ['2026-03-04'] });
  const r = await service.submit(emp, { ...week, endDate: '2026-03-09' }); // Tue..Mon with a Wed holiday and a weekend
  assert.equal(r.status, 'pending_checker');
  assert.equal(r.days, 4); // Tue 3, Thu 5, Fri 6, Mon 9
  assert.equal(r.employeeUid, EMP);
  assert.equal(r.statusLabel, 'รอผู้ตรวจสอบ');
});

test('submit validation: types, dates, half days, span, back-dating, weekend-only', async () => {
  const { service } = setup();
  const bad = (input, re) => assert.rejects(() => service.submit(emp, input), (e) => e.status === 400 && re.test(e.message));
  await bad({ ...week, leaveType: 'maternity' }, /leaveType/);
  await bad({ ...week, startDate: '2026-02-30' }, /startDate/);
  await bad({ ...week, endDate: '2026-03-01' }, /endDate/);
  await bad({ ...week, dayPart: 'AM' }, /single day/);
  await bad({ ...week, startDate: '2026-03-03', endDate: '2026-09-03' }, /at most/);
  await bad({ ...week, startDate: '2025-12-01', endDate: '2025-12-02' }, /older than/);
  await bad({ ...week, startDate: '2026-03-07', endDate: '2026-03-08' }, /no working day/); // Sat–Sun
  await bad({ ...week, reason: 'x'.repeat(201) }, /reason/);
  await bad({ ...week, extra: 1 }, /unknown field/);
  await assert.rejects(() => service.submit(emp, null), (e) => e.status === 400);
});

test('a half day counts 0.5; AM and PM of one day can coexist, a full day cannot overlap either', async () => {
  const { service } = setup();
  const am = await service.submit(emp, { leaveType: 'personal', startDate: '2026-03-03', endDate: '2026-03-03', dayPart: 'AM' });
  assert.equal(am.days, 0.5);
  await service.submit(emp, { leaveType: 'personal', startDate: '2026-03-03', endDate: '2026-03-03', dayPart: 'PM' });
  await assert.rejects(() => service.submit(emp, { leaveType: 'sick', startDate: '2026-03-03', endDate: '2026-03-03', dayPart: 'AM' }), (e) => e.status === 409);
  await assert.rejects(() => service.submit(emp, week), (e) => e.status === 409 && e.code === 'LEAVE_OVERLAP');
});

test('submit refuses days already recorded as leave (HIP) but ignores rejected ones', async () => {
  const { service, leaveRecords } = setup();
  const base = { employeeUid: EMP, leaveType: 'sick', dayPart: 'FULL', dayFraction: 1, reviewStatus: 'candidate', reviewReason: null, sourceSystem: 'hip', sourcePeriod: '2026-03', sourceLine: 1 };
  await leaveRecords.insertIgnore([{ ...base, leaveDate: '2026-03-04' }]);
  await assert.rejects(() => service.submit(emp, week), (e) => e.status === 409);
  leaveRecords.records[0].approvalStatus = 'rejected';
  assert.equal((await service.submit(emp, week)).status, 'pending_checker');
});

test('full approval: checker then a different executive; days are written approved and attendance is re-read', async () => {
  const { service, leaveRecords, reevaluated } = setup({ holidays: ['2026-03-04'] });
  const r = await service.submit(emp, week); // Tue, (Wed holiday), Thu -> 2 working days
  assert.equal(r.days, 2);

  let step = await service.decide(mgr, r.requestUid, { action: 'approve', note: 'ถูกต้อง' });
  assert.equal(step.request.status, 'pending_director');
  assert.equal(step.request.checker.decision, 'verified');
  assert.equal(leaveRecords.records.length, 0, 'nothing counts before the director approves');

  await assert.rejects(() => service.decide(mgr, r.requestUid, { action: 'approve' }), (e) => e.status === 403, 'a manager cannot decide at the director stage');
  step = await service.decide(ex1, r.requestUid, { action: 'approve' });
  assert.equal(step.request.status, 'approved');
  assert.deepEqual(leaveRecords.records.map((x) => x.leaveDate).sort(), ['2026-03-03', '2026-03-05']);
  assert.ok(leaveRecords.records.every((x) => x.approvalStatus === 'approved' && x.dayFraction === 1 && x.sourceSystem === 'leave_request' && x.reviewedByUid === EX1));
  assert.deepEqual(step.attendance, { recalculated: 2 });
  assert.equal(reevaluated.length, 2);
});

test('nothing is visible to the leave records (and so to balances) until the final approval', async () => {
  const { service, repositories } = setup();
  const r = await service.submit(emp, { leaveType: 'sick', startDate: '2026-03-03', endDate: '2026-03-03' });
  const records = () => repositories.leaveRecords.listForEmployee(EMP);
  assert.equal((await records()).length, 0);
  await service.decide(ex1, r.requestUid, { action: 'approve' });
  assert.equal((await records()).length, 0);
  await service.decide(ex2, r.requestUid, { action: 'approve' });
  const [row] = await records();
  assert.equal(row.approvalStatus, 'approved');
  assert.equal(row.leaveType, 'sick');
});

test('rejection at either stage ends the request and writes no days', async () => {
  const { service, leaveRecords } = setup();
  const a = await service.submit(emp, week);
  const rejectedAtChecker = await service.decide(mgr, a.requestUid, { action: 'reject', note: 'ไม่ครบ' });
  assert.equal(rejectedAtChecker.request.status, 'rejected');
  assert.equal(rejectedAtChecker.request.checker.decision, 'failed');

  const b = await service.submit(emp, { ...week, startDate: '2026-03-10', endDate: '2026-03-10' });
  await service.decide(mgr, b.requestUid, { action: 'approve' });
  const rejectedAtDirector = await service.decide(ex1, b.requestUid, { action: 'reject' });
  assert.equal(rejectedAtDirector.request.status, 'rejected');
  assert.equal(leaveRecords.records.length, 0);
  await assert.rejects(() => service.decide(ex1, b.requestUid, { action: 'approve' }), (e) => e.status === 409 && e.code === 'REQUEST_NOT_PENDING');
});

test('separation of duties: nobody decides their own request; the checker cannot also be the director', async () => {
  const { service } = setup();
  const own = await service.submit(ex1, { ...week, startDate: '2026-03-10', endDate: '2026-03-10' });
  await assert.rejects(() => service.decide(ex1, own.requestUid, { action: 'approve' }), (e) => e.status === 403);

  const r = await service.submit(emp, week);
  await service.decide(ex1, r.requestUid, { action: 'approve' }); // an executive may verify
  await assert.rejects(() => service.decide(ex1, r.requestUid, { action: 'approve' }), (e) => e.status === 403, 'same person cannot decide both stages');
  assert.equal((await service.decide(ex2, r.requestUid, { action: 'approve' })).request.status, 'approved');
});

test('scope: a manager only verifies people in their unit; employees and unrelated users cannot decide', async () => {
  const { service } = setup();
  const outsider = await service.submit(as('user', OTHER), week);
  await assert.rejects(() => service.decide(mgr, outsider.requestUid, { action: 'approve' }), (e) => e.status === 403);
  const r = await service.submit(emp, week);
  await assert.rejects(() => service.decide(as('user', OTHER), r.requestUid, { action: 'approve' }), (e) => e.status === 403);
  await assert.rejects(() => service.decide(as('admin', 'a'), r.requestUid, { action: 'approve' }), (e) => e.status === 403);
  await assert.rejects(() => service.decide(as('executive', 'no-grant'), r.requestUid, { action: 'approve' }), (e) => e.status === 403);
  await assert.rejects(() => service.decide(ex1, r.requestUid, { action: 'maybe' }), (e) => e.status === 400);
  await assert.rejects(() => service.decide(ex1, 'missing', { action: 'approve' }), (e) => e.status === 404);
});

test('inbox shows each reviewer only what they can act on, by stage', async () => {
  const { service } = setup();
  const a = await service.submit(emp, week);
  await service.submit(as('user', OTHER), { ...week, startDate: '2026-03-10', endDate: '2026-03-10' });

  const forManager = await service.inbox(mgr);
  assert.deepEqual(forManager.rows.map((r) => r.requestUid), [a.requestUid]);
  assert.equal(forManager.rows[0].stage, 0);

  assert.equal((await service.inbox(ex1)).rows.length, 2);
  assert.equal((await service.inbox(emp)).rows.length, 0);

  await service.decide(mgr, a.requestUid, { action: 'approve' });
  assert.equal((await service.inbox(mgr)).rows.length, 0);
  const stage1 = await service.inbox(ex1, { stage: '1' });
  assert.deepEqual(stage1.rows.map((r) => r.requestUid), [a.requestUid]);
  assert.deepEqual(stage1.counts, { 0: 1, 1: 1 });
  await assert.rejects(() => service.inbox(ex1, { stage: '7' }), (e) => e.status === 400);
});

test('cancel: only the owner, only while pending; nothing is written', async () => {
  const { service, leaveRecords } = setup();
  const r = await service.submit(emp, week);
  await assert.rejects(() => service.cancel(as('user', OTHER), r.requestUid), (e) => e.status === 404);
  assert.equal((await service.cancel(emp, r.requestUid)).status, 'cancelled');
  await assert.rejects(() => service.cancel(emp, r.requestUid), (e) => e.status === 409);
  await assert.rejects(() => service.decide(ex1, r.requestUid, { action: 'approve' }), (e) => e.status === 409);
  assert.equal(leaveRecords.records.length, 0);
  // a cancelled request frees its days
  assert.equal((await service.submit(emp, week)).status, 'pending_checker');
});

test('an approved request cannot be cancelled by the owner', async () => {
  const { service } = setup();
  const r = await service.submit(emp, week);
  await service.decide(mgr, r.requestUid, { action: 'approve' });
  await service.decide(ex1, r.requestUid, { action: 'approve' });
  await assert.rejects(() => service.cancel(emp, r.requestUid), (e) => e.status === 409);
});

test('mine lists only the caller\'s own requests, newest first', async () => {
  const { service } = setup();
  await service.submit(emp, week);
  await service.submit(as('user', OTHER), { ...week, startDate: '2026-03-10', endDate: '2026-03-10' });
  await service.submit(emp, { ...week, startDate: '2026-03-16', endDate: '2026-03-16' });
  const { rows } = await service.mine(emp);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.employeeUid === EMP && r.mine));
  assert.equal(rows[0].startDate, '2026-03-16');
});

test('a day already recorded by someone else between submit and approval blocks the approval cleanly', async () => {
  const { service, leaveRecords } = setup();
  const r = await service.submit(emp, { leaveType: 'sick', startDate: '2026-03-03', endDate: '2026-03-03' });
  await service.decide(mgr, r.requestUid, { action: 'approve' });
  leaveRecords.records.push({ recordUid: 'x', employeeUid: EMP, leaveDate: '2026-03-03', dayPart: 'FULL', sourceSystem: 'leave_request', approvalStatus: 'approved' });
  await assert.rejects(() => service.decide(ex1, r.requestUid, { action: 'approve' }), (e) => e.status === 409 && e.code === 'LEAVE_OVERLAP');
  assert.equal((await service.inbox(ex1, { stage: '1' })).rows.length, 1, 'still pending, nothing half-applied');
});

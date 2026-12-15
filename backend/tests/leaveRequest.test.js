const assert = require('node:assert/strict');
const test = require('node:test');
const zlib = require('node:zlib');

const { createLeaveRequestService } = require('../src/services/leaveRequestService');
const { LeaveRecordRepository } = require('../src/repositories/leaveRecordRepository');
const { LeaveRequestRepository } = require('../src/repositories/leaveRequestRepository');

const EMP = 'aaaaaaaa-0000-0000-0000-000000000001'; // พนักงานส่วนงานจ้างเหมา in the manager's unit
const OTHER = 'bbbbbbbb-0000-0000-0000-000000000002'; // contract, outside the manager's unit
const MGR = 'cccccccc-0000-0000-0000-000000000003';
const EX1 = 'dddddddd-0000-0000-0000-000000000004';
const EX2 = 'eeeeeeee-0000-0000-0000-000000000005';
const ADMIN = 'ffffffff-0000-0000-0000-000000000006';
const UNIV = 'abababab-0000-0000-0000-000000000007'; // พนักงานมหาวิทยาลัย: uses the ERP, not this system
const as = (role, employeeUid) => ({ role, employeeUid });
const emp = as('user', EMP);
const other = as('user', OTHER);
const mgr = as('manager', MGR);
const ex1 = as('executive', EX1);
const ex2 = as('executive', EX2);
const admin = as('admin', ADMIN);
const NOW = () => new Date('2026-03-02T03:00:00Z'); // Monday 2026-03-02, 10:00 in Bangkok

// A real, tiny PNG (the printed form embeds it).
function crc32(buf) {
  let c; let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n += 1) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(width = 60, height = 20) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 0; // 8-bit grey
  const raw = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y += 1) raw[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const SIG = `data:image/png;base64,${png().toString('base64')}`;
const PDF_FILE = { fileName: 'ใบรับรองแพทย์.pdf', contentType: 'application/pdf', dataBase64: Buffer.from('%PDF-1.4\n%test\n').toString('base64') };

function setup({ holidays = [], reevaluate, executiveApproval = false } = {}) {
  const leaveRecords = new LeaveRecordRepository();
  const leaveRequests = new LeaveRequestRepository(leaveRecords);
  const people = [
    [EMP, 'contract'], [OTHER, 'contract'], [MGR, 'university'], [EX1, 'university'], [EX2, 'university'], [ADMIN, 'university'], [UNIV, 'university'],
  ].map(([employeeUid, employeeType], i) => ({
    employeeUid, employeeType, employeeId: `10${i}`, titleTh: 'นาย', firstNameTh: `ชื่อ${i}`, lastNameTh: 'ทดสอบ', position: `ตำแหน่ง${i}`, department: 'กองทดสอบ', status: 'active',
  }));
  const repositories = {
    leaveRecords, leaveRequests,
    employees: { async list() { return people; }, async findByUid(uid) { return people.find((p) => p.employeeUid === uid) || null; } },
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
    repositories, now: NOW, executiveApproval,
    dayReevaluator: reevaluate || (async (_a, uid, date) => { reevaluated.push(`${uid}|${date}`); }),
  });
  return { service, repositories, leaveRecords, leaveRequests, reevaluated };
}
const week = { leaveType: 'sick', startDate: '2026-03-03', endDate: '2026-03-05', reason: 'ไข้หวัด', contactAddress: '99 ม.1 ต.หนองหาร เชียงใหม่', contactPhone: '081-234-5678', signature: SIG }; // Tue–Thu
const sign = { signature: SIG };
const approve = (note) => ({ action: 'approve', ...sign, ...(note ? { note } : {}) });
const reject = (note) => ({ action: 'reject', ...sign, ...(note ? { note } : {}) });

test('only พนักงานส่วนงานจ้างเหมา (contract) may submit; other staff use the ERP', async () => {
  const { service } = setup();
  for (const who of [as('user', UNIV), as('admin', ADMIN), as('user', 'nobody')]) {
    await assert.rejects(() => service.submit(who, week), (e) => e.status === 403 && e.code === 'LEAVE_REQUEST_NOT_ELIGIBLE', who.employeeUid);
  }
  assert.equal((await service.submit(emp, week)).status, 'pending_checker');
});

test('submit counts working days only and starts at the checker stage', async () => {
  const { service } = setup({ holidays: ['2026-03-04'] });
  const r = await service.submit(emp, { ...week, endDate: '2026-03-09' }); // Tue..Mon with a Wed holiday and a weekend
  assert.equal(r.status, 'pending_checker');
  assert.equal(r.days, 4); // Tue 3, Thu 5, Fri 6, Mon 9
  assert.equal(r.employeeUid, EMP);
  assert.equal(r.statusLabel, 'รอผู้ตรวจสอบ');
  assert.equal(r.contactPhone, '081-234-5678');
  assert.equal(r.employeeName, 'นาย ชื่อ0 ทดสอบ');
});

test('submit validation: types, dates, half days, span, back-dating, weekend-only, contact details, signature', async () => {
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
  await bad({ ...week, contactAddress: ' ' }, /contactAddress/);
  await bad({ ...week, contactAddress: 'x'.repeat(201) }, /contactAddress/);
  await bad({ ...week, contactPhone: 'call me' }, /contactPhone/);
  await bad({ ...week, signature: undefined }, /signature/);
  await bad({ ...week, signature: 'data:image/png;base64,AAAA' }, /signature/);
  await bad({ ...week, signature: 'data:image/jpeg;base64,AAAA' }, /signature/);
  await bad({ ...week, signature: `data:image/png;base64,${png(5000, 10).toString('base64')}` }, /dimensions/);
  await assert.rejects(() => service.submit(emp, null), (e) => e.status === 400);
});

test('attachments: PDF/JPEG/PNG verified by content, at most three, each at most 2 MB; stored and listed without bytes', async () => {
  const { service, leaveRequests } = setup();
  const bad = (attachments, re) => assert.rejects(() => service.submit(emp, { ...week, attachments }), (e) => e.status === 400 && re.test(e.message));
  await bad('x', /list/);
  await bad([PDF_FILE, PDF_FILE, PDF_FILE, PDF_FILE], /at most 3/);
  await bad([{ ...PDF_FILE, contentType: 'text/html' }], /only PDF/);
  await bad([{ ...PDF_FILE, dataBase64: Buffer.from('<html>not a pdf</html>').toString('base64') }], /does not match/);
  await bad([{ ...PDF_FILE, dataBase64: '!!!!' }], /base64/);
  await bad([{ ...PDF_FILE, dataBase64: Buffer.concat([Buffer.from('%PDF-1.4'), Buffer.alloc(2 * 1024 * 1024)]).toString('base64') }], /larger than 2 MB/);

  const r = await service.submit(emp, { ...week, attachments: [PDF_FILE, { fileName: '../x/scan.png', contentType: 'image/png', dataBase64: png().toString('base64') }] });
  assert.equal(r.attachments.length, 2);
  assert.deepEqual(r.attachments.map((a) => a.fileName), ['ใบรับรองแพทย์.pdf', 'scan.png']);
  assert.ok(r.attachments.every((a) => a.attachmentUid && a.sizeBytes > 0 && !('content' in a)));
  const file = await service.attachment(emp, r.requestUid, r.attachments[0].attachmentUid);
  assert.equal(file.contentType, 'application/pdf');
  assert.equal(file.content.subarray(0, 5).toString(), '%PDF-');
  assert.equal(leaveRequests.files.length, 2);
});

test('attachment access: the owner and people who can act on the request, nobody else', async () => {
  const { service } = setup();
  const r = await service.submit(emp, { ...week, attachments: [PDF_FILE] });
  const id = r.attachments[0].attachmentUid;
  for (const who of [admin, mgr]) assert.equal((await service.attachment(who, r.requestUid, id)).fileName, 'ใบรับรองแพทย์.pdf');
  for (const who of [other, ex1, as('user', UNIV)]) {
    await assert.rejects(() => service.attachment(who, r.requestUid, id), (e) => e.status === 403);
  }
  await assert.rejects(() => service.attachment(emp, r.requestUid, 'missing'), (e) => e.status === 404);
});

test('a half day counts 0.5; AM and PM of one day can coexist, a full day cannot overlap either', async () => {
  const { service } = setup();
  const day = { ...week, leaveType: 'personal', startDate: '2026-03-03', endDate: '2026-03-03' };
  const am = await service.submit(emp, { ...day, dayPart: 'AM' });
  assert.equal(am.days, 0.5);
  await service.submit(emp, { ...day, dayPart: 'PM' });
  await assert.rejects(() => service.submit(emp, { ...day, leaveType: 'sick', dayPart: 'AM' }), (e) => e.status === 409);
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

test('full approval: an ADMIN verifies and decides; days are written approved, attendance re-read, signers captured', async () => {
  const { service, leaveRecords, reevaluated, leaveRequests } = setup({ holidays: ['2026-03-04'] });
  const r = await service.submit(emp, week); // Tue, (Wed holiday), Thu -> 2 working days
  assert.equal(r.days, 2);

  let step = await service.decide(mgr, r.requestUid, approve('ถูกต้อง'));
  assert.equal(step.request.status, 'pending_director');
  assert.equal(step.request.checker.decision, 'verified');
  assert.equal(step.request.checker.name, 'นาย ชื่อ2 ทดสอบ');
  assert.equal(step.request.checker.position, 'ตำแหน่ง2');
  assert.equal(leaveRecords.records.length, 0, 'nothing counts before the final approval');

  await assert.rejects(() => service.decide(mgr, r.requestUid, approve()), (e) => e.status === 403, 'a manager cannot decide at the second stage');
  step = await service.decide(admin, r.requestUid, approve());
  assert.equal(step.request.status, 'approved');
  assert.equal(step.request.director.name, 'นาย ชื่อ5 ทดสอบ');
  assert.deepEqual(leaveRecords.records.map((x) => x.leaveDate).sort(), ['2026-03-03', '2026-03-05']);
  assert.ok(leaveRecords.records.every((x) => x.approvalStatus === 'approved' && x.dayFraction === 1 && x.sourceSystem === 'leave_request' && x.reviewedByUid === ADMIN));
  assert.deepEqual(step.attendance, { recalculated: 2 });
  assert.equal(reevaluated.length, 2);
  const stored = await leaveRequests.findForm(r.requestUid);
  assert.equal(stored.checkerSignature, SIG);
  assert.equal(stored.directorSignature, SIG);
  assert.equal(stored.directorDate, '2026-03-02');
});

test('an admin may do both stages on one request (the form has two signature blocks, one signer is allowed)', async () => {
  const { service } = setup();
  const r = await service.submit(emp, week);
  assert.equal((await service.decide(admin, r.requestUid, approve())).request.status, 'pending_director');
  assert.equal((await service.decide(admin, r.requestUid, approve())).request.status, 'approved');
});

test('executives are NOT approvers yet (owner decision); the switch turns the old behaviour on, with separation of duties', async () => {
  const off = setup();
  const r = await off.service.submit(emp, week);
  await assert.rejects(() => off.service.decide(ex1, r.requestUid, approve()), (e) => e.status === 403);
  assert.equal((await off.service.inbox(ex1)).rows.length, 0);

  const on = setup({ executiveApproval: true });
  const q = await on.service.submit(emp, week);
  assert.equal((await on.service.decide(ex1, q.requestUid, approve())).request.status, 'pending_director');
  await assert.rejects(() => on.service.decide(ex1, q.requestUid, approve()), (e) => e.status === 403, 'the checker cannot also decide');
  assert.equal((await on.service.decide(ex2, q.requestUid, approve())).request.status, 'approved');
});

test('a decision needs a valid signature and an allowed note', async () => {
  const { service } = setup();
  const r = await service.submit(emp, week);
  const bad = (body, re) => assert.rejects(() => service.decide(admin, r.requestUid, body), (e) => e.status === 400 && re.test(e.message));
  await bad({ action: 'approve' }, /signature/);
  await bad({ action: 'approve', signature: 'nope' }, /signature/);
  await bad({ action: 'approve', ...sign, note: 'x'.repeat(201) }, /note/);
  await bad({ action: 'maybe', ...sign }, /action/);
  await assert.rejects(() => service.decide(admin, r.requestUid, null), (e) => e.status === 400);
  assert.equal((await service.inbox(admin, { stage: '0' })).rows.length, 1, 'nothing changed');
});

test('rejection at either stage ends the request and writes no days', async () => {
  const { service, leaveRecords } = setup();
  const a = await service.submit(emp, week);
  const rejectedAtChecker = await service.decide(mgr, a.requestUid, reject('ไม่ครบ'));
  assert.equal(rejectedAtChecker.request.status, 'rejected');
  assert.equal(rejectedAtChecker.request.checker.decision, 'failed');

  const b = await service.submit(emp, { ...week, startDate: '2026-03-10', endDate: '2026-03-10' });
  await service.decide(mgr, b.requestUid, approve());
  const rejectedAtDirector = await service.decide(admin, b.requestUid, reject());
  assert.equal(rejectedAtDirector.request.status, 'rejected');
  assert.equal(leaveRecords.records.length, 0);
  await assert.rejects(() => service.decide(admin, b.requestUid, approve()), (e) => e.status === 409 && e.code === 'REQUEST_NOT_PENDING');
});

test('nobody decides their own request, even an admin who is also a contract employee', async () => {
  const { service } = setup();
  const r = await service.submit(emp, week);
  await assert.rejects(() => service.decide(emp, r.requestUid, approve()), (e) => e.status === 403);
});

test('scope: a manager only verifies people in their unit; employees and unrelated users cannot decide', async () => {
  const { service } = setup();
  const outsider = await service.submit(other, week);
  await assert.rejects(() => service.decide(mgr, outsider.requestUid, approve()), (e) => e.status === 403);
  const r = await service.submit(emp, week);
  await assert.rejects(() => service.decide(other, r.requestUid, approve()), (e) => e.status === 403);
  await assert.rejects(() => service.decide(as('executive', 'no-grant'), r.requestUid, approve()), (e) => e.status === 403);
  await assert.rejects(() => service.decide(as('manager', 'no-grant'), r.requestUid, approve()), (e) => e.status === 403);
  await assert.rejects(() => service.decide(admin, 'missing', approve()), (e) => e.status === 404);
});

test('inbox shows each reviewer only what they can act on, by stage; an admin sees everything', async () => {
  const { service } = setup();
  const a = await service.submit(emp, week);
  await service.submit(other, { ...week, startDate: '2026-03-10', endDate: '2026-03-10' });

  const forManager = await service.inbox(mgr);
  assert.deepEqual(forManager.rows.map((r) => r.requestUid), [a.requestUid]);
  assert.equal(forManager.rows[0].stage, 0);
  assert.equal((await service.inbox(admin)).rows.length, 2);
  assert.equal((await service.inbox(emp)).rows.length, 0);

  await service.decide(mgr, a.requestUid, approve());
  assert.equal((await service.inbox(mgr)).rows.length, 0);
  const stage1 = await service.inbox(admin, { stage: '1' });
  assert.deepEqual(stage1.rows.map((r) => r.requestUid), [a.requestUid]);
  assert.deepEqual(stage1.counts, { 0: 1, 1: 1 });
  await assert.rejects(() => service.inbox(admin, { stage: '7' }), (e) => e.status === 400);
});

test('cancel: only the owner, only while pending; nothing is written', async () => {
  const { service, leaveRecords } = setup();
  const r = await service.submit(emp, week);
  await assert.rejects(() => service.cancel(other, r.requestUid), (e) => e.status === 404);
  assert.equal((await service.cancel(emp, r.requestUid)).status, 'cancelled');
  await assert.rejects(() => service.cancel(emp, r.requestUid), (e) => e.status === 409);
  await assert.rejects(() => service.decide(admin, r.requestUid, approve()), (e) => e.status === 409);
  assert.equal(leaveRecords.records.length, 0);
  assert.equal((await service.submit(emp, week)).status, 'pending_checker', 'a cancelled request frees its days');
});

test('an approved request cannot be cancelled by the owner', async () => {
  const { service } = setup();
  const r = await service.submit(emp, week);
  await service.decide(admin, r.requestUid, approve());
  await service.decide(admin, r.requestUid, approve());
  await assert.rejects(() => service.cancel(emp, r.requestUid), (e) => e.status === 409);
});

test('mine lists only the caller\'s own requests, newest first', async () => {
  const { service } = setup();
  await service.submit(emp, week);
  await service.submit(other, { ...week, startDate: '2026-03-10', endDate: '2026-03-10' });
  await service.submit(emp, { ...week, startDate: '2026-03-16', endDate: '2026-03-16' });
  const { rows } = await service.mine(emp);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.employeeUid === EMP && r.mine));
  assert.equal(rows[0].startDate, '2026-03-16');
});

test('nothing is visible to the leave records (and so to balances) until the final approval', async () => {
  const { service, repositories } = setup();
  const r = await service.submit(emp, { ...week, startDate: '2026-03-03', endDate: '2026-03-03' });
  const records = () => repositories.leaveRecords.listForEmployee(EMP);
  await service.decide(admin, r.requestUid, approve());
  assert.equal((await records()).length, 0);
  await service.decide(admin, r.requestUid, approve());
  const [row] = await records();
  assert.equal(row.approvalStatus, 'approved');
  assert.equal(row.leaveType, 'sick');
});

test('a day recorded by someone else between submit and approval blocks the approval cleanly', async () => {
  const { service, leaveRecords } = setup();
  const r = await service.submit(emp, { ...week, startDate: '2026-03-03', endDate: '2026-03-03' });
  await service.decide(admin, r.requestUid, approve());
  leaveRecords.records.push({ recordUid: 'x', employeeUid: EMP, leaveDate: '2026-03-03', dayPart: 'FULL', sourceSystem: 'leave_request', approvalStatus: 'approved' });
  await assert.rejects(() => service.decide(admin, r.requestUid, approve()), (e) => e.status === 409 && e.code === 'LEAVE_OVERLAP');
  assert.equal((await service.inbox(admin, { stage: '1' })).rows.length, 1, 'still pending, nothing half-applied');
});

test('the printed form is a PDF for the owner and approvers, for sick/personal and for vacation', async () => {
  const { service } = setup();
  const sick = await service.submit(emp, week);
  const vac = await service.submit(emp, { ...week, leaveType: 'vacation', startDate: '2026-03-16', endDate: '2026-03-17' });
  await service.decide(mgr, sick.requestUid, approve('เห็นควรอนุญาต'));
  await service.decide(admin, sick.requestUid, approve('อนุญาต'));
  for (const [id, who] of [[sick.requestUid, emp], [sick.requestUid, admin], [vac.requestUid, emp], [vac.requestUid, mgr]]) {
    const form = await service.form(who, id);
    assert.equal(form.contentType, 'application/pdf');
    assert.equal(form.buffer.subarray(0, 5).toString(), '%PDF-');
    assert.ok(form.buffer.length > 8000);
  }
  await assert.rejects(() => service.form(other, sick.requestUid), (e) => e.status === 403);
  await assert.rejects(() => service.form(ex1, sick.requestUid), (e) => e.status === 403);
  await assert.rejects(() => service.form(emp, 'missing'), (e) => e.status === 404);
});

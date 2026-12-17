const assert = require('node:assert/strict');
const test = require('node:test');
const zlib = require('node:zlib');

const { createLeaveRequestService } = require('../src/services/leaveRequestService');
const { LeaveRecordRepository } = require('../src/repositories/leaveRecordRepository');
const { LeaveRequestRepository } = require('../src/repositories/leaveRequestRepository');
const { LeaveCommitteeRepository } = require('../src/repositories/leaveCommitteeRepository');

const EMP = 'aaaaaaaa-0000-0000-0000-000000000001'; // พนักงานส่วนงานจ้างเหมา in กองบริหารงานสำนักวิจัยฯ (DIV_OFFICE)
const OTHER = 'bbbbbbbb-0000-0000-0000-000000000002'; // contract, in กองบริหารงานวิจัย (DIV_RESEARCH)
const MGR = 'cccccccc-0000-0000-0000-000000000003'; // DIV_OFFICE committee: 1 ผู้ตรวจสอบระดับงาน/สาขา/หลักสูตร
const EX1 = 'dddddddd-0000-0000-0000-000000000004'; //                       2 หัวหน้าผู้ตรวจสอบระดับหน่วยงาน
const EX2 = 'eeeeeeee-0000-0000-0000-000000000005'; //                       3 ผู้บังคับบัญชาระดับต้น
const ADMIN = 'ffffffff-0000-0000-0000-000000000006';
const UNIV = 'abababab-0000-0000-0000-000000000007'; // พนักงานมหาวิทยาลัย: uses the ERP, not this system
const SEN = '99999999-0000-0000-0000-000000000008';
const as = (role, employeeUid) => ({ role, employeeUid });
const emp = as('user', EMP);
const other = as('user', OTHER);
const mgr = as('manager', MGR);
const ex1 = as('executive', EX1);
const ex2 = as('executive', EX2);
const sen = as('user', SEN); // 4 ผู้บังคับบัญชาระดับสูง (a plain user: committee seats carry the power, not the role)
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

const FULL_COMMITTEE = { section_checker: MGR, unit_head_checker: EX1, first_supervisor: EX2, senior_supervisor: SEN };

function setup({ holidays = [], reevaluate, committee = FULL_COMMITTEE, research = { senior_supervisor: SEN } } = {}) {
  const leaveRecords = new LeaveRecordRepository();
  const leaveRequests = new LeaveRequestRepository(leaveRecords);
  const leaveCommittee = new LeaveCommitteeRepository();
  const people = [
    [EMP, 'contract'], [OTHER, 'contract'], [MGR, 'university'], [EX1, 'university'], [EX2, 'university'], [ADMIN, 'university'], [UNIV, 'university'], [SEN, 'university'],
  ].map(([employeeUid, employeeType], i) => ({
    employeeUid, employeeType, employeeId: `10${i}`, titleTh: 'นาย', firstNameTh: `ชื่อ${i}`, lastNameTh: 'ทดสอบ', position: `ตำแหน่ง${i}`, department: 'กองทดสอบ', status: 'active',
  }));
  for (const [orgUnitCode, roles] of [['DIV_OFFICE', committee], ['DIV_RESEARCH', research]]) {
    for (const [roleCode, employeeUid] of Object.entries(roles)) leaveCommittee.rows.push({ orgUnitCode, roleCode, employeeUid, updatedByUid: ADMIN });
  }
  const memberships = [{ employeeUid: EMP, orgUnitCode: 'DIV_OFFICE' }, { employeeUid: OTHER, orgUnitCode: 'DIV_RESEARCH' }];
  const repositories = {
    leaveRecords, leaveRequests, leaveCommittee,
    employees: { async list() { return people; }, async findByUid(uid) { return people.find((p) => p.employeeUid === uid) || null; } },
    attendanceHolidays: { async listApproved() { return holidays.map((date) => ({ date })); } },
    authorization: { async listMemberships() { return memberships; } },
  };
  const reevaluated = [];
  const service = createLeaveRequestService({
    repositories, now: NOW,
    dayReevaluator: reevaluate || (async (_a, uid, date) => { reevaluated.push(`${uid}|${date}`); }),
  });
  return { service, repositories, leaveRecords, leaveRequests, leaveCommittee, people, memberships, reevaluated };
}
const week = { leaveType: 'sick', startDate: '2026-03-03', endDate: '2026-03-05', reason: 'ไข้หวัด', contactAddress: '99 ม.1 ต.หนองหาร เชียงใหม่', contactPhone: '081-234-5678', signature: SIG }; // Tue–Thu
const sign = { signature: SIG };
const approve = (note) => ({ action: 'approve', ...sign, ...(note ? { note } : {}) });
const reject = (note) => ({ action: 'reject', ...sign, ...(note ? { note } : {}) });
const ROLE1 = 'รอผู้ตรวจสอบระดับงาน/สาขา/หลักสูตร';
/** The four committee members decide in order; returns the last result. */
async function walk(service, requestUid, who = [mgr, ex1, ex2, sen]) {
  let last;
  for (const person of who) last = await service.decide(person, requestUid, approve());
  return last;
}

test('only พนักงานส่วนงานจ้างเหมา (contract) may submit; other staff use the ERP', async () => {
  const { service } = setup();
  for (const who of [as('user', UNIV), as('admin', ADMIN), as('user', 'nobody')]) {
    await assert.rejects(() => service.submit(who, week), (e) => e.status === 403 && e.code === 'LEAVE_REQUEST_NOT_ELIGIBLE', who.employeeUid);
  }
  const r = await service.submit(emp, week);
  assert.equal(r.status, 'pending');
  assert.equal(r.currentStage, 1);
});

test('submit counts working days only, snapshots the unit committee and waits at the first role', async () => {
  const { service } = setup({ holidays: ['2026-03-04'] });
  const r = await service.submit(emp, { ...week, endDate: '2026-03-09' }); // Tue..Mon with a Wed holiday and a weekend
  assert.equal(r.days, 4); // Tue 3, Thu 5, Fri 6, Mon 9
  assert.equal(r.employeeUid, EMP);
  assert.equal(r.statusLabel, ROLE1);
  assert.equal(r.contactPhone, '081-234-5678');
  assert.equal(r.employeeName, 'นาย ชื่อ0 ทดสอบ');
  assert.deepEqual(r.stages.map((s) => [s.stage, s.roleCode, s.assignee.name, s.assignee.position, s.format, s.decision]), [
    [1, 'section_checker', 'นาย ชื่อ2 ทดสอบ', 'ตำแหน่ง2', 'โครงสร้าง', null],
    [2, 'unit_head_checker', 'นาย ชื่อ3 ทดสอบ', 'ตำแหน่ง3', 'โครงสร้าง', null],
    [3, 'first_supervisor', 'นาย ชื่อ4 ทดสอบ', 'ตำแหน่ง4', 'โครงสร้าง', null],
    [4, 'senior_supervisor', 'นาย ชื่อ7 ทดสอบ', 'ตำแหน่ง7', 'โครงสร้าง', null],
  ]);
  assert.deepEqual(r.stages.map((s) => s.roleLabel), ['ผู้ตรวจสอบระดับงาน/สาขา/หลักสูตร', 'หัวหน้าผู้ตรวจสอบระดับหน่วยงาน', 'ผู้บังคับบัญชาระดับต้น', 'ผู้บังคับบัญชาระดับสูง']);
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

test('a unit without a final approver cannot take requests; a unit without any committee neither', async () => {
  const noFinal = setup({ committee: { section_checker: MGR, unit_head_checker: EX1 } });
  await assert.rejects(() => noFinal.service.submit(emp, week), (e) => e.status === 409 && e.code === 'COMMITTEE_NOT_CONFIGURED' && /ผู้บังคับบัญชาระดับสูง/.test(e.message));
  assert.equal(noFinal.leaveRequests.rows.length, 0, 'nothing is stored for a refused request');
  const none = setup({ committee: {} });
  await assert.rejects(() => none.service.submit(emp, week), (e) => e.status === 409 && e.code === 'COMMITTEE_NOT_CONFIGURED');
  const noUnit = setup();
  noUnit.memberships.length = 0;
  await assert.rejects(() => noUnit.service.submit(emp, week), (e) => e.status === 409 && e.code === 'COMMITTEE_NOT_CONFIGURED' && /กอง/.test(e.message));
  noUnit.memberships.push({ employeeUid: EMP, orgUnitCode: 'DIV_OFFICE' }, { employeeUid: EMP, orgUnitCode: 'DIV_RESEARCH' });
  await assert.rejects(() => noUnit.service.submit(emp, week), (e) => e.code === 'COMMITTEE_NOT_CONFIGURED', 'two กอง is ambiguous, not a guess');
});

test('roles nobody holds are skipped: only the final approver is enough, and a requester on the committee is skipped', async () => {
  const solo = setup({ committee: { senior_supervisor: SEN } });
  const r = await solo.service.submit(emp, week);
  assert.deepEqual(r.stages.map((s) => s.stage), [4]);
  assert.equal(r.currentStage, 4);
  assert.equal((await solo.service.decide(sen, r.requestUid, approve())).request.status, 'approved');

  const gaps = setup({ committee: { section_checker: MGR, senior_supervisor: SEN } });
  const g = await gaps.service.submit(emp, week);
  assert.deepEqual(g.stages.map((s) => s.stage), [1, 4]);
  const after = await gaps.service.decide(mgr, g.requestUid, approve());
  assert.equal(after.request.currentStage, 4, 'skips the empty roles 2 and 3');
  assert.equal(after.request.statusLabel, 'รอผู้บังคับบัญชาระดับสูง');

  // The requester holds a seat in her own unit: she cannot check herself, her seat is left out of her own requests.
  const self = setup({ committee: { section_checker: EMP, senior_supervisor: SEN } });
  assert.deepEqual((await self.service.submit(emp, week)).stages.map((s) => s.stage), [4]);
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

test('attachment access: the owner, the admin and the committee of that request, nobody else', async () => {
  const { service } = setup();
  const r = await service.submit(emp, { ...week, attachments: [PDF_FILE] });
  const id = r.attachments[0].attachmentUid;
  for (const who of [emp, admin, mgr, ex1, ex2, sen]) assert.equal((await service.attachment(who, r.requestUid, id)).fileName, 'ใบรับรองแพทย์.pdf');
  for (const who of [other, as('user', UNIV), as('executive', 'no-grant'), as('manager', 'no-grant')]) {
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
  assert.equal((await service.submit(emp, week)).status, 'pending');
});

test('full approval: the four roles decide in order; days are written only after the last one, signers captured', async () => {
  const { service, leaveRecords, reevaluated, leaveRequests } = setup({ holidays: ['2026-03-04'] });
  const r = await service.submit(emp, week); // Tue, (Wed holiday), Thu -> 2 working days
  assert.equal(r.days, 2);

  let step = await service.decide(mgr, r.requestUid, approve('ถูกต้อง'));
  assert.equal(step.request.status, 'pending');
  assert.equal(step.request.currentStage, 2);
  assert.equal(step.request.statusLabel, 'รอหัวหน้าผู้ตรวจสอบระดับหน่วยงาน');
  assert.deepEqual([step.request.stages[0].decision, step.request.stages[0].decisionLabel, step.request.stages[0].note], ['approved', 'ตรวจสอบแล้ว', 'ถูกต้อง']);
  assert.deepEqual(step.request.stages[0].signer, { name: 'นาย ชื่อ2 ทดสอบ', position: 'ตำแหน่ง2' });

  step = await service.decide(ex1, r.requestUid, approve());
  assert.equal(step.request.currentStage, 3);
  step = await service.decide(ex2, r.requestUid, approve('เห็นควรอนุญาต'));
  assert.equal(step.request.currentStage, 4);
  assert.equal(step.request.stages[2].decisionLabel, 'เห็นชอบ');
  assert.equal(leaveRecords.records.length, 0, 'nothing counts before the final approval');

  step = await service.decide(sen, r.requestUid, approve());
  assert.equal(step.request.status, 'approved');
  assert.equal(step.request.currentStage, null);
  assert.equal(step.request.stages[3].decisionLabel, 'อนุญาต');
  assert.deepEqual(leaveRecords.records.map((x) => x.leaveDate).sort(), ['2026-03-03', '2026-03-05']);
  assert.ok(leaveRecords.records.every((x) => x.approvalStatus === 'approved' && x.dayFraction === 1 && x.sourceSystem === 'leave_request' && x.reviewedByUid === SEN));
  assert.deepEqual(step.attendance, { recalculated: 2 });
  assert.equal(reevaluated.length, 2);
  const stored = await leaveRequests.listStages([r.requestUid], true);
  assert.equal(stored.length, 4);
  assert.ok(stored.every((s) => s.signature === SIG && s.decisionDate === '2026-03-02'));
  assert.deepEqual((await leaveRequests.audit(r.requestUid)).map((a) => [a.action, a.stageNo]), [['submit', null], ['verify', 1], ['verify', 2], ['endorse', 3], ['approve', 4]]);
});

test('only the person at the current stage decides (plus the admin); the others get 403 and nothing changes', async () => {
  const { service } = setup();
  const r = await service.submit(emp, week);
  for (const who of [ex1, ex2, sen, emp, other, as('user', UNIV)]) {
    await assert.rejects(() => service.decide(who, r.requestUid, approve()), (e) => e.status === 403, who.employeeUid);
  }
  await service.decide(mgr, r.requestUid, approve());
  await assert.rejects(() => service.decide(mgr, r.requestUid, approve()), (e) => e.status === 403, 'a role that already signed cannot sign again');
  await assert.rejects(() => service.decide(sen, r.requestUid, approve()), (e) => e.status === 403, 'the last role cannot skip ahead');
  assert.equal((await service.inbox(admin)).rows[0].stage, 2);
});

test('the admin (owner) may decide at any stage, covering a missing assignee, and signs in their own name', async () => {
  const { service } = setup();
  const r = await service.submit(emp, week);
  const first = await service.decide(admin, r.requestUid, approve());
  assert.equal(first.request.stages[0].signer.name, 'นาย ชื่อ5 ทดสอบ');
  assert.equal(first.request.stages[0].assignee.name, 'นาย ชื่อ2 ทดสอบ', 'the seat still shows who it was assigned to');
  assert.equal((await walk(service, r.requestUid, [admin, admin, admin])).request.status, 'approved');
});

test('executives and managers have no approval power unless they hold a seat', async () => {
  const { service } = setup({ committee: { senior_supervisor: SEN } });
  const r = await service.submit(emp, week);
  for (const who of [ex1, ex2, mgr, as('executive', 'no-grant'), as('manager', 'no-grant')]) {
    await assert.rejects(() => service.decide(who, r.requestUid, approve()), (e) => e.status === 403);
    assert.equal((await service.inbox(who)).rows.length, 0);
  }
});

test('a decision needs a valid signature and an allowed note', async () => {
  const { service } = setup();
  const r = await service.submit(emp, week);
  const bad = (body, re) => assert.rejects(() => service.decide(mgr, r.requestUid, body), (e) => e.status === 400 && re.test(e.message));
  await bad({ action: 'approve' }, /signature/);
  await bad({ action: 'approve', signature: 'nope' }, /signature/);
  await bad({ action: 'approve', ...sign, note: 'x'.repeat(201) }, /note/);
  await bad({ action: 'maybe', ...sign }, /action/);
  await assert.rejects(() => service.decide(mgr, r.requestUid, null), (e) => e.status === 400);
  assert.equal((await service.inbox(mgr, { stage: '1' })).rows.length, 1, 'nothing changed');
});

test('rejection at any role ends the request, writes no days and blocks further decisions', async () => {
  const { service, leaveRecords } = setup();
  const a = await service.submit(emp, week);
  const atFirst = await service.decide(mgr, a.requestUid, reject('ไม่ครบ'));
  assert.equal(atFirst.request.status, 'rejected');
  assert.equal(atFirst.request.stages[0].decisionLabel, 'ไม่ผ่านการตรวจสอบ');
  assert.equal(atFirst.request.currentStage, null);

  const b = await service.submit(emp, { ...week, startDate: '2026-03-10', endDate: '2026-03-10' });
  await service.decide(mgr, b.requestUid, approve());
  await service.decide(ex1, b.requestUid, approve());
  const atThird = await service.decide(ex2, b.requestUid, reject());
  assert.equal(atThird.request.status, 'rejected');
  assert.equal(atThird.request.stages[2].decisionLabel, 'ไม่เห็นชอบ');

  const c = await service.submit(emp, { ...week, startDate: '2026-03-11', endDate: '2026-03-11' });
  await walk(service, c.requestUid, [mgr, ex1, ex2]);
  assert.equal((await service.decide(sen, c.requestUid, reject())).request.stages[3].decisionLabel, 'ไม่อนุญาต');

  assert.equal(leaveRecords.records.length, 0);
  await assert.rejects(() => service.decide(admin, b.requestUid, approve()), (e) => e.status === 409 && e.code === 'REQUEST_NOT_PENDING');
});

test('nobody decides their own request, even a committee member or the admin', async () => {
  const { service } = setup({ committee: { senior_supervisor: SEN }, research: { senior_supervisor: SEN } });
  const r = await service.submit(emp, week);
  await assert.rejects(() => service.decide(emp, r.requestUid, approve()), (e) => e.status === 403);
  await assert.rejects(() => service.decide(admin, 'missing', approve()), (e) => e.status === 404);
});

test('inbox: each person sees only what waits at their seat, with counts per stage; the admin sees everything', async () => {
  const { service } = setup();
  const a = await service.submit(emp, week);
  const b = await service.submit(other, { ...week, startDate: '2026-03-10', endDate: '2026-03-10' }); // DIV_RESEARCH: only SEN

  const forManager = await service.inbox(mgr);
  assert.deepEqual(forManager.rows.map((r) => r.requestUid), [a.requestUid]);
  assert.equal(forManager.rows[0].stage, 1);
  assert.deepEqual((await service.inbox(sen)).rows.map((r) => r.requestUid), [b.requestUid]);
  assert.equal((await service.inbox(admin)).rows.length, 2);
  assert.equal((await service.inbox(emp)).rows.length, 0);

  await service.decide(mgr, a.requestUid, approve());
  assert.equal((await service.inbox(mgr)).rows.length, 0);
  const stage2 = await service.inbox(admin, { stage: '2' });
  assert.deepEqual(stage2.rows.map((r) => r.requestUid), [a.requestUid]);
  assert.deepEqual(stage2.counts, { 1: 0, 2: 1, 3: 0, 4: 1 });
  assert.deepEqual((await service.inbox(ex1)).rows.map((r) => r.requestUid), [a.requestUid]);
  await assert.rejects(() => service.inbox(admin, { stage: '0' }), (e) => e.status === 400);
  await assert.rejects(() => service.inbox(admin, { stage: '5' }), (e) => e.status === 400);
});

test('the committee is a snapshot: changing it later does not move a request already filed', async () => {
  const { service, leaveCommittee } = setup();
  const r = await service.submit(emp, week);
  await leaveCommittee.replaceUnit('DIV_OFFICE', { section_checker: null, unit_head_checker: null, first_supervisor: null, senior_supervisor: OTHER }, ADMIN);
  await assert.rejects(() => service.decide(other, r.requestUid, approve()), (e) => e.status === 403);
  assert.equal((await service.decide(mgr, r.requestUid, approve())).request.currentStage, 2, 'the filed committee still applies');
  const later = await service.submit(emp, { ...week, startDate: '2026-03-10', endDate: '2026-03-10' });
  assert.deepEqual(later.stages.map((s) => s.stage), [4], 'a new request uses the new committee');
});

test('cancel: only the owner, only while pending; nothing is written', async () => {
  const { service, leaveRecords } = setup();
  const r = await service.submit(emp, week);
  await assert.rejects(() => service.cancel(other, r.requestUid), (e) => e.status === 404);
  const mid = await service.submit(emp, { ...week, startDate: '2026-03-10', endDate: '2026-03-10' });
  await service.decide(mgr, mid.requestUid, approve());
  assert.equal((await service.cancel(emp, mid.requestUid)).status, 'cancelled', 'cancellable at any stage while pending');
  assert.equal((await service.cancel(emp, r.requestUid)).status, 'cancelled');
  await assert.rejects(() => service.cancel(emp, r.requestUid), (e) => e.status === 409);
  await assert.rejects(() => service.decide(admin, r.requestUid, approve()), (e) => e.status === 409);
  assert.equal(leaveRecords.records.length, 0);
  assert.equal((await service.submit(emp, week)).status, 'pending', 'a cancelled request frees its days');
});

test('a decision made while the owner cancels loses cleanly (409) and changes nothing', async () => {
  const { service, leaveRequests } = setup();
  const r = await service.submit(emp, week);
  const stale = leaveRequests.applyTransition.bind(leaveRequests);
  let armed = true; // the owner's cancel lands between the decider reading the request and writing the decision, once
  leaveRequests.applyTransition = async (uid, expected, ...rest) => {
    if (armed) { armed = false; await service.cancel(emp, uid); }
    return stale(uid, expected, ...rest);
  };
  await assert.rejects(() => service.decide(mgr, r.requestUid, approve()), (e) => e.status === 409 && e.code === 'REQUEST_NOT_PENDING');
  assert.equal((await leaveRequests.findByUid(r.requestUid)).status, 'cancelled');
});

test('an approved request cannot be cancelled by the owner', async () => {
  const { service } = setup();
  const r = await service.submit(emp, week);
  await walk(service, r.requestUid);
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
  await walk(service, r.requestUid, [mgr, ex1, ex2]);
  assert.equal((await records()).length, 0);
  await service.decide(sen, r.requestUid, approve());
  const [row] = await records();
  assert.equal(row.approvalStatus, 'approved');
  assert.equal(row.leaveType, 'sick');
});

test('a day recorded by someone else between submit and approval blocks the final approval cleanly', async () => {
  const { service, leaveRecords } = setup();
  const r = await service.submit(emp, { ...week, startDate: '2026-03-03', endDate: '2026-03-03' });
  await walk(service, r.requestUid, [mgr, ex1, ex2]);
  leaveRecords.records.push({ recordUid: 'x', employeeUid: EMP, leaveDate: '2026-03-03', dayPart: 'FULL', sourceSystem: 'leave_request', approvalStatus: 'approved' });
  await assert.rejects(() => service.decide(sen, r.requestUid, approve()), (e) => e.status === 409 && e.code === 'LEAVE_OVERLAP');
  const waiting = await service.inbox(admin, { stage: '4' });
  assert.equal(waiting.rows.length, 1, 'still pending at the last role, nothing half-applied');
  assert.equal(waiting.rows[0].stages[3].decision, null);
});

test('requests filed before the committee existed (migration 038) stay readable and cancellable, but are not decided', async () => {
  const { service, leaveRequests } = setup();
  leaveRequests.rows.push({
    requestUid: 'legacy-1', employeeUid: EMP, leaveType: 'sick', requestDate: '2026-03-01', startDate: '2026-03-10', endDate: '2026-03-10', dayPart: 'FULL', days: 1,
    reason: null, contactAddress: 'x', contactPhone: '081-234-5678', requesterSignature: SIG, status: 'pending_checker', currentStage: null,
    checkerDecision: null, directorDecision: null, createdAt: '2026-03-01T00:00:00Z',
  });
  const { rows } = await service.mine(emp);
  assert.equal(rows[0].status, 'pending_checker');
  assert.deepEqual(rows[0].stages, []);
  await assert.rejects(() => service.decide(admin, 'legacy-1', approve()), (e) => e.status === 409 && e.code === 'LEGACY_REQUEST');
  assert.equal((await service.inbox(admin)).rows.length, 0);
  assert.equal((await service.form(emp, 'legacy-1')).contentType, 'application/pdf');
  assert.equal((await service.cancel(emp, 'legacy-1')).status, 'cancelled');
});

test('the printed form is a PDF for the owner, the admin and the committee; page 2 lists the committee', async () => {
  const { service } = setup();
  const sick = await service.submit(emp, week);
  const vac = await service.submit(emp, { ...week, leaveType: 'vacation', startDate: '2026-03-16', endDate: '2026-03-17' });
  await walk(service, sick.requestUid, [mgr, ex1]);
  const pages = (buffer) => (buffer.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
  for (const [id, who] of [[sick.requestUid, emp], [sick.requestUid, admin], [sick.requestUid, ex2], [vac.requestUid, emp], [vac.requestUid, sen]]) {
    const form = await service.form(who, id);
    assert.equal(form.contentType, 'application/pdf');
    assert.equal(form.buffer.subarray(0, 5).toString(), '%PDF-');
    assert.ok(form.buffer.length > 8000);
    assert.equal(pages(form.buffer), 2, 'form + committee page');
  }
  await assert.rejects(() => service.form(other, sick.requestUid), (e) => e.status === 403);
  await assert.rejects(() => service.form(as('executive', 'no-grant'), sick.requestUid), (e) => e.status === 403);
  await assert.rejects(() => service.form(emp, 'missing'), (e) => e.status === 404);
});

test('myCommittee shows the caller\'s unit as the "ตอนที่ 4" table, and says what is missing', async () => {
  const { service } = setup({ committee: { section_checker: MGR, senior_supervisor: SEN } });
  const mine = await service.myCommittee(emp);
  assert.deepEqual([mine.admin, mine.seats], [false, []]);
  assert.deepEqual((await service.myCommittee(mgr)).seats.map((x) => [x.unitCode, x.roleCode]), [['DIV_OFFICE', 'section_checker']], 'a seat holder is told which seat');
  assert.equal((await service.myCommittee(admin)).admin, true);
  assert.deepEqual(mine.unit, { code: 'DIV_OFFICE', nameTh: 'กองบริหารงานสำนักวิจัยฯ' });
  assert.equal(mine.ready, true);
  assert.deepEqual(mine.rows.map((r) => [r.name, r.roleLabel, r.format]), [
    ['นาย ชื่อ2 ทดสอบ', 'ผู้ตรวจสอบระดับงาน/สาขา/หลักสูตร', 'โครงสร้าง'],
    ['นาย ชื่อ7 ทดสอบ', 'ผู้บังคับบัญชาระดับสูง', 'โครงสร้าง'],
  ]);
  const empty = setup({ research: {} });
  const none = await empty.service.myCommittee(other);
  assert.equal(none.ready, false);
  assert.match(none.problem, /ผู้บังคับบัญชาระดับสูง/);
  assert.deepEqual(none.rows, []);
});

test('committee management is for the admin only, per กอง, audited, one role per person', async () => {
  const { service, leaveCommittee } = setup({ committee: {} });
  const view = await service.committees(admin);
  assert.deepEqual(view.roles.map((r) => [r.stage, r.code, r.required]), [[1, 'section_checker', false], [2, 'unit_head_checker', false], [3, 'first_supervisor', false], [4, 'senior_supervisor', true]]);
  assert.equal(view.units.length, 3);
  assert.equal(view.units[0].ready, false);
  assert.ok(view.candidates.some((c) => c.employeeUid === MGR && c.employeeId));
  for (const who of [emp, mgr, ex1, sen]) {
    await assert.rejects(() => service.committees(who), (e) => e.status === 403);
    await assert.rejects(() => service.saveCommittee(who, 'DIV_OFFICE', { assignments: { senior_supervisor: SEN } }), (e) => e.status === 403);
  }

  const saved = await service.saveCommittee(admin, 'DIV_OFFICE', { assignments: { section_checker: MGR, senior_supervisor: SEN } });
  assert.equal(saved.ready, true);
  assert.deepEqual(saved.assignments.map((a) => a.employeeUid), [MGR, null, null, SEN]);
  assert.equal(saved.assignments[3].name, 'นาย ชื่อ7 ทดสอบ');
  assert.deepEqual(leaveCommittee.auditRows.map((a) => [a.roleCode, a.beforeUid, a.afterUid, a.actorUid]), [['section_checker', null, MGR, ADMIN], ['senior_supervisor', null, SEN, ADMIN]]);

  await service.saveCommittee(admin, 'DIV_OFFICE', { assignments: { section_checker: MGR } });
  assert.equal(leaveCommittee.auditRows.length, 2, 'an unchanged seat writes nothing');
  const cleared = await service.saveCommittee(admin, 'DIV_OFFICE', { assignments: { section_checker: null } });
  assert.deepEqual(cleared.assignments.map((a) => a.employeeUid), [null, null, null, SEN], 'omitted roles stay, null clears');
  // Moving a person between roles in one save is fine; the same person in two roles is not.
  await service.saveCommittee(admin, 'DIV_OFFICE', { assignments: { section_checker: SEN, senior_supervisor: MGR } });
  const bad = (unit, body, re) => assert.rejects(() => service.saveCommittee(admin, unit, body), (e) => e.status === 400 && re.test(e.message));
  await bad('DIV_OFFICE', { assignments: { first_supervisor: SEN } }, /only one committee role/);
  await bad('DIV_OFFICE', { assignments: { boss: SEN } }, /unknown role/);
  await bad('DIV_OFFICE', { assignments: { first_supervisor: 'nobody' } }, /not found/);
  await bad('DIV_OFFICE', { assignments: { first_supervisor: 5 } }, /employeeUid/);
  await bad('DIV_OFFICE', { assignments: 'x' }, /assignments/);
  await bad('DIV_OFFICE', {}, /assignments/);
  await bad('DIV_NOPE', { assignments: { senior_supervisor: SEN } }, /กอง/);
  assert.deepEqual((await service.committees(admin)).units[0].assignments.map((a) => a.employeeUid), [SEN, null, null, MGR], 'refused saves changed nothing');
});

test('an inactive person cannot be put on the committee, and an inactive assignee is skipped at filing', async () => {
  const { service, people } = setup();
  people.find((p) => p.employeeUid === EX1).status = 'inactive';
  await assert.rejects(() => service.saveCommittee(admin, 'DIV_OFFICE', { assignments: { first_supervisor: EX1 } }), (e) => e.status === 400);
  const r = await service.submit(emp, week);
  assert.deepEqual(r.stages.map((s) => s.stage), [1, 3, 4], 'role 2 has nobody active, so it is skipped');
  people.find((p) => p.employeeUid === SEN).status = 'inactive';
  await assert.rejects(() => service.submit(emp, { ...week, startDate: '2026-03-10', endDate: '2026-03-10' }), (e) => e.code === 'COMMITTEE_NOT_CONFIGURED');
});

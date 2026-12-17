/**
 * Leave requests through the REAL MariaDB repositories and schema (migrations 038 + 039): the form round-trips
 * (signatures, a Thai-named attachment), the CHECK constraints hold, the unit committee is stored and audited, the
 * four-role approval snapshots the committee, writes its audit trail and the approved day rows in one transaction, two
 * simultaneous decisions end with exactly one winner, a failing day-row insert rolls the whole decision back, and cancel
 * is final. Skipped where no database exists.
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const zlib = require('node:zlib');
const { randomUUID } = require('node:crypto');

const { isDatabaseConfigured, createMariaDbRepositories } = require('../src/repositories/mariadbRepositories');
const { getPool, closePool } = require('../src/db/pool');
const { createLeaveRequestService } = require('../src/services/leaveRequestService');

function shouldRunMariaDb() {
  if (process.env.RUN_MARIADB_TESTS === '1') return true;
  if (process.env.CI === 'true' || process.env.CI === '1') return isDatabaseConfigured();
  return false;
}
const NOW = () => new Date('2026-10-01T03:00:00Z'); // Thursday 2026-10-01, 10:00 in Bangkok; the dates below avoid Thai public holidays, so the working days are the weekdays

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
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y += 1) raw[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const SIG = `data:image/png;base64,${png().toString('base64')}`;
const FILE_BYTES = Buffer.from('%PDF-1.4\n%mariadb round trip\n');
const FILE = { fileName: 'ใบรับรองแพทย์.pdf', contentType: 'application/pdf', dataBase64: FILE_BYTES.toString('base64') };
const base = { leaveType: 'sick', reason: 'ไข้หวัด', contactAddress: '99 ม.1 ต.หนองหาร เชียงใหม่', contactPhone: '081-234-5678', signature: SIG };
const approve = { action: 'approve', signature: SIG };

test('leave requests on MariaDB', { skip: !shouldRunMariaDb() }, async (t) => {
  const config = require('../src/config');
  const pool = getPool(config.database);
  const repositories = createMariaDbRepositories();
  const [staff, boss, c1, c2, c3, c4] = Array.from({ length: 6 }, () => randomUUID());
  const UNIT = 'DIV_OFFICE';
  for (const [id, tag, type] of [[staff, 's', 'contract'], [boss, 'b', 'university'], [c1, 'c1', 'university'], [c2, 'c2', 'university'], [c3, 'c3', 'university'], [c4, 'c4', 'university']]) {
    await pool.query(
      `INSERT INTO employees (employee_uid, employee_id, first_name_th, last_name_th, email, department, employee_type, status, role, position, created_at, updated_at)
       VALUES (?, ?, 'ทดสอบ', 'ใบลา', ?, 'test', ?, 'active', 'user', ?, NOW(), NOW())`,
      [id, `LR${tag}${id.slice(0, 6)}`, `${id}@leave-request.test`, type, `ตำแหน่ง ${tag}`],
    );
  }
  await repositories.authorization.addMembership(staff, UNIT);
  const everyone = [staff, boss, c1, c2, c3, c4];
  t.after(async () => {
    await pool.query('DELETE FROM leave_request_audit WHERE request_uid IN (SELECT request_uid FROM leave_request WHERE employee_uid = ?)', [staff]).catch(() => {});
    await pool.query('DELETE FROM employee_leave_record WHERE employee_uid = ?', [staff]).catch(() => {});
    await pool.query('DELETE FROM leave_request WHERE employee_uid = ?', [staff]).catch(() => {}); // attachments and stages cascade
    await pool.query('DELETE FROM leave_approval_committee WHERE employee_uid IN (?)', [everyone]).catch(() => {});
    await pool.query('DELETE FROM leave_approval_committee_audit WHERE actor_uid IN (?)', [everyone]).catch(() => {});
    await pool.query('DELETE FROM employee_org_membership WHERE employee_uid = ?', [staff]).catch(() => {});
    await pool.query('DELETE FROM employees WHERE employee_uid IN (?)', [everyone]).catch(() => {});
    await closePool();
  });

  const reevaluated = [];
  const service = createLeaveRequestService({
    repositories, now: NOW, dayReevaluator: async (_auth, uid, date) => { reevaluated.push(`${uid}|${date}`); },
  });
  const me = { role: 'user', employeeUid: staff };
  const admin = { role: 'admin', employeeUid: boss }; // the owner sets the committee and may cover any seat
  const seat = (uid) => ({ role: 'user', employeeUid: uid });
  const walk = async (requestUid, uids) => { for (const uid of uids) await service.decide(seat(uid), requestUid, approve); };
  const auditOf = async (requestUid) => (await pool.query('SELECT action, stage_no, before_status, after_status, actor_uid FROM leave_request_audit WHERE request_uid = ? ORDER BY id', [requestUid]))[0];
  const dayRows = async (requestUid, employeeUid = staff) => (await pool.query(
    "SELECT leave_date, leave_type, approval_status, source_system FROM employee_leave_record WHERE employee_uid = ? AND source_system = 'leave_request' ORDER BY leave_date", [employeeUid],
  ))[0];

  await t.test('without a committee the unit cannot take requests; the owner then sets it and every change is audited', async () => {
    await assert.rejects(() => service.submit(me, { ...base, startDate: '2026-10-05', endDate: '2026-10-05' }), (e) => e.status === 409 && e.code === 'COMMITTEE_NOT_CONFIGURED');
    const saved = await service.saveCommittee(admin, UNIT, { assignments: { section_checker: c1, unit_head_checker: c2, first_supervisor: c3, senior_supervisor: c4 } });
    assert.equal(saved.ready, true);
    assert.deepEqual(saved.assignments.map((a) => a.employeeUid), [c1, c2, c3, c4]);
    await assert.rejects(() => service.saveCommittee(admin, UNIT, { assignments: { first_supervisor: c1 } }), (e) => e.status === 400, 'the unique key / service check: one role per person');
    assert.deepEqual((await repositories.leaveCommittee.listForUnit(UNIT)).map((r) => r.employeeUid).sort(), [c1, c2, c3, c4].sort(), 'a refused save changed nothing');
    // moving a person between roles in ONE save works (the old seat is cleared first), and is audited
    await service.saveCommittee(admin, UNIT, { assignments: { section_checker: c2, unit_head_checker: c1 } });
    await service.saveCommittee(admin, UNIT, { assignments: { section_checker: c1, unit_head_checker: c2 } });
    const audit = (await pool.query('SELECT role_code, before_uid, after_uid, actor_uid FROM leave_approval_committee_audit WHERE actor_uid = ? ORDER BY id', [boss]))[0];
    assert.equal(audit.length, 4 + 4, 'four seats filled, then two swaps of two seats');
    assert.ok(audit.every((a) => a.actor_uid === boss));
  });

  let approved;

  await t.test('a request round-trips: dates, numbers, signature, a Thai-named attachment, one audit row', async () => {
    const created = await service.submit(me, { ...base, startDate: '2026-10-05', endDate: '2026-10-07', attachments: [FILE] });
    assert.equal(created.status, 'pending');
    assert.equal(created.currentStage, 1);
    assert.deepEqual(created.stages.map((x) => [x.stage, x.roleCode, x.assignee.name]), [[1, 'section_checker', 'ทดสอบ ใบลา'], [2, 'unit_head_checker', 'ทดสอบ ใบลา'], [3, 'first_supervisor', 'ทดสอบ ใบลา'], [4, 'senior_supervisor', 'ทดสอบ ใบลา']]);
    const stored = await repositories.leaveRequests.findByUid(created.requestUid);
    assert.equal(stored.startDate, '2026-10-05');
    assert.equal(stored.endDate, '2026-10-07');
    assert.equal(stored.requestDate, '2026-10-01');
    assert.equal(typeof stored.days, 'number');
    assert.equal(stored.days, 3);
    assert.equal(stored.requesterSignature, undefined, 'the list/detail read never carries the signature');
    assert.equal((await repositories.leaveRequests.findForm(created.requestUid)).requesterSignature, SIG);

    const metas = await repositories.leaveRequests.listAttachmentMeta([created.requestUid]);
    assert.equal(metas.length, 1);
    assert.equal(metas[0].fileName, 'ใบรับรองแพทย์.pdf');
    const file = await repositories.leaveRequests.getAttachment(created.requestUid, metas[0].attachmentUid);
    assert.ok(Buffer.compare(file.content, FILE_BYTES) === 0, 'the attachment bytes come back unchanged');
    assert.equal(await repositories.leaveRequests.getAttachment(created.requestUid, randomUUID()), null);
    assert.deepEqual(await repositories.leaveRequests.listAttachmentMeta([]), []);

    assert.deepEqual((await auditOf(created.requestUid)).map((a) => [a.action, a.before_status, a.after_status]), [['submit', null, 'pending']]);
    assert.equal((await repositories.leaveRequests.listForEmployee(staff))[0].requestUid, created.requestUid);
    assert.ok((await repositories.leaveRequests.listByStatus(['pending'])).some((r) => r.requestUid === created.requestUid));
    assert.equal((await repositories.leaveRequests.listActiveOverlapping(staff, '2026-10-07', '2026-10-09')).length, 1);
    assert.equal((await repositories.leaveRequests.listActiveOverlapping(staff, '2026-10-08', '2026-10-09')).length, 0);
    approved = created;
  });

  await t.test('the schema itself refuses a reversed range and a half day over several dates', async () => {
    const insert = (start, end, part) => pool.query(
      `INSERT INTO leave_request (request_uid, employee_uid, leave_type, request_date, start_date, end_date, day_part, days, contact_address, contact_phone,
         requester_signature, status, created_at, updated_at)
       VALUES (?, ?, 'sick', '2026-10-01', ?, ?, ?, 1, 'a', '1', 'x', 'pending', NOW(), NOW())`, [randomUUID(), staff, start, end, part],
    );
    await assert.rejects(() => insert('2026-10-14', '2026-10-09', 'FULL'));
    await assert.rejects(() => insert('2026-10-09', '2026-10-14', 'AM'));
    await assert.rejects(() => pool.query(
      "INSERT INTO leave_request (request_uid, employee_uid, leave_type, request_date, start_date, end_date, days, contact_address, contact_phone, requester_signature, status, created_at, updated_at) VALUES (?, ?, 'sick', '2026-10-01', '2026-10-09', '2026-10-09', 1, 'a', '1', 'x', 'pending', NOW(), NOW())",
      [randomUUID(), randomUUID()],
    ), 'an unknown employee is refused by the foreign key');
  });

  await t.test('four-role approval: snapshots, per-stage decisions, audit trail and approved day rows in one transaction', async () => {
    await assert.rejects(() => service.decide(seat(c4), approved.requestUid, approve), (e) => e.status === 403, 'the last seat cannot skip ahead');
    const step1 = await service.decide(seat(c1), approved.requestUid, { ...approve, note: 'ครบถ้วน' });
    assert.equal(step1.request.status, 'pending');
    assert.equal(step1.request.currentStage, 2);
    assert.equal((await dayRows()).length, 0, 'nothing is deducted before the final approval');
    const [first] = await repositories.leaveRequests.listStages([approved.requestUid], true);
    assert.equal(first.decision, 'approved');
    assert.equal(first.signature, SIG);
    assert.equal(first.signerUid, c1);
    assert.match(first.signerName, /ทดสอบ/);
    assert.equal(first.decisionDate, '2026-10-01');
    assert.equal(first.note, 'ครบถ้วน');
    assert.equal((await repositories.leaveRequests.listStages([approved.requestUid]))[0].signature, undefined, 'the list read never carries signatures');

    await walk(approved.requestUid, [c2, c3]);
    assert.equal((await dayRows()).length, 0);
    const done = await service.decide(seat(c4), approved.requestUid, approve);
    assert.equal(done.request.status, 'approved');
    assert.equal(done.request.currentStage, null);
    const rows = await dayRows();
    assert.deepEqual(rows.map((r) => [r.leave_date instanceof Date ? r.leave_date.toISOString().slice(0, 10) : String(r.leave_date).slice(0, 10), r.leave_type, r.approval_status]),
      [['2026-10-05', 'sick', 'approved'], ['2026-10-06', 'sick', 'approved'], ['2026-10-07', 'sick', 'approved']]);
    assert.equal(reevaluated.length, 3, 'each approved day is re-evaluated');
    assert.deepEqual((await auditOf(approved.requestUid)).map((a) => [a.action, a.stage_no, a.after_status, a.actor_uid]),
      [['submit', null, 'pending', staff], ['verify', 1, 'pending', c1], ['verify', 2, 'pending', c2], ['endorse', 3, 'pending', c3], ['approve', 4, 'approved', c4]]);

    await assert.rejects(() => service.decide(admin, approved.requestUid, approve), (e) => e.status === 409);
    // the same days cannot be asked for again once they are approved
    await assert.rejects(() => service.submit(me, { ...base, startDate: '2026-10-06', endDate: '2026-10-06' }), (e) => e.status === 409 && e.code === 'LEAVE_OVERLAP');
  });

  await t.test('the committee is a snapshot: a later change does not move a request already filed', async () => {
    const r = await service.submit(me, { ...base, startDate: '2026-10-08', endDate: '2026-10-08' });
    await service.saveCommittee(admin, UNIT, { assignments: { section_checker: c3, first_supervisor: c1 } });
    await assert.rejects(() => service.decide(seat(c3), r.requestUid, approve), (e) => e.status === 403, 'the new holder of seat 1 is not on this request');
    await service.decide(seat(c1), r.requestUid, approve); // the filed assignee still decides seat 1
    await service.saveCommittee(admin, UNIT, { assignments: { section_checker: c1, first_supervisor: c3 } });
    await service.cancel(me, r.requestUid);
  });

  await t.test('two simultaneous decisions: exactly one wins, the other is refused, one audit row', async () => {
    const r = await service.submit(me, { ...base, leaveType: 'personal', startDate: '2026-10-09', endDate: '2026-10-09' });
    const results = await Promise.allSettled([service.decide(seat(c1), r.requestUid, approve), service.decide(seat(c1), r.requestUid, approve)]);
    const won = results.filter((x) => x.status === 'fulfilled');
    const lost = results.filter((x) => x.status === 'rejected');
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.ok([403, 409].includes(lost[0].reason.status), `the loser is refused (${lost[0].reason.status})`);
    assert.equal((await repositories.leaveRequests.findByUid(r.requestUid)).currentStage, 2);
    assert.deepEqual((await auditOf(r.requestUid)).map((a) => a.action), ['submit', 'verify']);

    // The database itself guards the stage: two writers holding the same stale view cannot both apply.
    const patch = { status: 'pending', currentStage: 3 };
    const stage = { stageNo: 2, decision: 'approved', note: null, signerUid: c2, signerName: 'x', signerPosition: 'y', decisionDate: '2026-10-01', signature: SIG };
    const audit = { actorUid: c2, action: 'verify', stageNo: 2, beforeStatus: 'pending', afterStatus: 'pending', note: null };
    const both = await Promise.all([1, 2].map(() => repositories.leaveRequests.applyTransition(r.requestUid, { status: 'pending', currentStage: 2 }, patch, audit, [], stage)));
    assert.deepEqual(both.map((x) => x.conflict).sort(), [false, true]);
    assert.deepEqual((await auditOf(r.requestUid)).map((a) => a.action), ['submit', 'verify', 'verify']);
  });

  await t.test('a day row that cannot be written rolls the whole final decision back', async () => {
    const r = await service.submit(me, { ...base, leaveType: 'personal', startDate: '2026-10-14', endDate: '2026-10-15' });
    await walk(r.requestUid, [c1, c2, c3]);
    // a stray row appears for the second day after the clash check ran (e.g. another import)
    await pool.query(
      `INSERT INTO employee_leave_record (record_uid, employee_uid, leave_date, leave_type, day_part, day_fraction, review_status, approval_status,
         source_system, source_period, source_line, created_at, updated_at)
       VALUES (?, ?, '2026-10-15', 'personal', 'FULL', 1, 'candidate', 'approved', 'leave_request', '2026-10', 0, NOW(), NOW())`, [randomUUID(), staff],
    );
    const before = (await dayRows()).length;
    await assert.rejects(() => service.decide(seat(c4), r.requestUid, approve), (e) => e.status === 409 && e.code === 'LEAVE_OVERLAP');
    const waiting = await repositories.leaveRequests.findByUid(r.requestUid);
    assert.deepEqual([waiting.status, waiting.currentStage], ['pending', 4], 'the request stays waiting at the last seat');
    assert.equal((await repositories.leaveRequests.listStages([r.requestUid]))[3].decision, null, 'the stage decision was rolled back too');
    assert.equal((await dayRows()).length, before, 'the first day row was rolled back, not left behind');
    assert.deepEqual((await auditOf(r.requestUid)).map((a) => a.action), ['submit', 'verify', 'verify', 'endorse'], 'no approve audit row');
  });

  await t.test('a rejection writes no day rows; cancel is final and only for the owner', async () => {
    const rejected = await service.submit(me, { ...base, startDate: '2026-10-19', endDate: '2026-10-19' });
    const out = await service.decide(seat(c1), rejected.requestUid, { action: 'reject', signature: SIG, note: 'ไม่ครบ' });
    assert.equal(out.request.status, 'rejected');
    assert.equal(out.request.currentStage, null);
    assert.equal((await repositories.leaveRequests.listStages([rejected.requestUid]))[0].decision, 'rejected');

    const open = await service.submit(me, { ...base, startDate: '2026-10-20', endDate: '2026-10-20' });
    await assert.rejects(() => service.cancel(admin, open.requestUid), (e) => e.status === 404);
    assert.equal((await service.cancel(me, open.requestUid)).status, 'cancelled');
    await assert.rejects(() => service.cancel(me, open.requestUid), (e) => e.status === 409);
    await assert.rejects(() => service.decide(seat(c1), open.requestUid, approve), (e) => e.status === 409);
    assert.equal((await repositories.leaveRequests.listActiveOverlapping(staff, '2026-10-20', '2026-10-20')).length, 0, 'a cancelled request no longer blocks the day');
    assert.deepEqual((await auditOf(open.requestUid)).map((a) => a.action), ['submit', 'cancel']);
    assert.ok((await dayRows()).every((row) => !String(row.leave_date).includes('2026-10-19')));
  });

  await t.test('the printed form renders from the database row, with the committee page', async () => {
    const form = await service.form(admin, approved.requestUid);
    const bytes = Buffer.isBuffer(form) ? form : form.buffer || form.pdf;
    assert.ok(Buffer.isBuffer(bytes) && bytes.subarray(0, 5).toString() === '%PDF-', 'a PDF came back');
  });
});

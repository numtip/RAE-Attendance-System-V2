/**
 * Leave requests through the REAL MariaDB repositories and schema (migration 038): the form round-trips (signatures,
 * a Thai-named attachment), the CHECK constraints hold, the two-stage approval writes its audit trail and the approved
 * day rows in one transaction, two simultaneous decisions end with exactly one winner, a failing day-row insert rolls
 * the whole decision back, and cancel is final. Skipped where no database exists.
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
  const [staff, boss] = [randomUUID(), randomUUID()];
  for (const [id, tag, type] of [[staff, 's', 'contract'], [boss, 'b', 'university']]) {
    await pool.query(
      `INSERT INTO employees (employee_uid, employee_id, first_name_th, last_name_th, email, department, employee_type, status, role, created_at, updated_at)
       VALUES (?, ?, 'ทดสอบ', 'ใบลา', ?, 'test', ?, 'active', 'user', NOW(), NOW())`,
      [id, `LR${tag}${id.slice(0, 6)}`, `${id}@leave-request.test`, type],
    );
  }
  t.after(async () => {
    await pool.query('DELETE FROM leave_request_audit WHERE request_uid IN (SELECT request_uid FROM leave_request WHERE employee_uid = ?)', [staff]).catch(() => {});
    await pool.query('DELETE FROM employee_leave_record WHERE employee_uid = ?', [staff]).catch(() => {});
    await pool.query('DELETE FROM leave_request WHERE employee_uid = ?', [staff]).catch(() => {}); // attachments cascade
    await pool.query('DELETE FROM employees WHERE employee_uid IN (?)', [[staff, boss]]).catch(() => {});
    await closePool();
  });

  const reevaluated = [];
  const service = createLeaveRequestService({
    repositories, now: NOW, dayReevaluator: async (_auth, uid, date) => { reevaluated.push(`${uid}|${date}`); },
  });
  const me = { role: 'user', employeeUid: staff };
  const admin = { role: 'admin', employeeUid: boss }; // the administrator approves at both stages
  const auditOf = async (requestUid) => (await pool.query('SELECT action, before_status, after_status, actor_uid FROM leave_request_audit WHERE request_uid = ? ORDER BY id', [requestUid]))[0];
  const dayRows = async (requestUid, employeeUid = staff) => (await pool.query(
    "SELECT leave_date, leave_type, approval_status, source_system FROM employee_leave_record WHERE employee_uid = ? AND source_system = 'leave_request' ORDER BY leave_date", [employeeUid],
  ))[0];

  let approved;

  await t.test('a request round-trips: dates, numbers, signature, a Thai-named attachment, one audit row', async () => {
    const created = await service.submit(me, { ...base, startDate: '2026-10-05', endDate: '2026-10-07', attachments: [FILE] });
    assert.equal(created.status, 'pending_checker');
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

    assert.deepEqual((await auditOf(created.requestUid)).map((a) => [a.action, a.before_status, a.after_status]), [['submit', null, 'pending_checker']]);
    assert.equal((await repositories.leaveRequests.listForEmployee(staff))[0].requestUid, created.requestUid);
    assert.ok((await repositories.leaveRequests.listByStatus(['pending_checker'])).some((r) => r.requestUid === created.requestUid));
    assert.equal((await repositories.leaveRequests.listActiveOverlapping(staff, '2026-10-07', '2026-10-09')).length, 1);
    assert.equal((await repositories.leaveRequests.listActiveOverlapping(staff, '2026-10-08', '2026-10-09')).length, 0);
    approved = created;
  });

  await t.test('the schema itself refuses a reversed range and a half day over several dates', async () => {
    const insert = (start, end, part) => pool.query(
      `INSERT INTO leave_request (request_uid, employee_uid, leave_type, request_date, start_date, end_date, day_part, days, contact_address, contact_phone,
         requester_signature, status, created_at, updated_at)
       VALUES (?, ?, 'sick', '2026-10-01', ?, ?, ?, 1, 'a', '1', 'x', 'pending_checker', NOW(), NOW())`, [randomUUID(), staff, start, end, part],
    );
    await assert.rejects(() => insert('2026-10-14', '2026-10-09', 'FULL'));
    await assert.rejects(() => insert('2026-10-09', '2026-10-14', 'AM'));
    await assert.rejects(() => pool.query(
      "INSERT INTO leave_request (request_uid, employee_uid, leave_type, request_date, start_date, end_date, days, contact_address, contact_phone, requester_signature, status, created_at, updated_at) VALUES (?, ?, 'sick', '2026-10-01', '2026-10-09', '2026-10-09', 1, 'a', '1', 'x', 'pending_checker', NOW(), NOW())",
      [randomUUID(), randomUUID()],
    ), 'an unknown employee is refused by the foreign key');
  });

  await t.test('two-stage approval: snapshots, audit trail and approved day rows in one transaction', async () => {
    const step1 = await service.decide(admin, approved.requestUid, { ...approve, note: 'ครบถ้วน' });
    assert.equal(step1.request.status, 'pending_director');
    assert.equal((await dayRows()).length, 0, 'nothing is deducted before the final approval');
    const mid = await repositories.leaveRequests.findForm(approved.requestUid);
    assert.equal(mid.checkerDecision, 'verified');
    assert.equal(mid.checkerSignature, SIG);
    assert.match(mid.checkerName, /ทดสอบ/);
    assert.equal(mid.checkerDate, '2026-10-01');

    const step2 = await service.decide(admin, approved.requestUid, approve);
    assert.equal(step2.request.status, 'approved');
    const rows = await dayRows();
    assert.deepEqual(rows.map((r) => [r.leave_date instanceof Date ? r.leave_date.toISOString().slice(0, 10) : String(r.leave_date).slice(0, 10), r.leave_type, r.approval_status]),
      [['2026-10-05', 'sick', 'approved'], ['2026-10-06', 'sick', 'approved'], ['2026-10-07', 'sick', 'approved']]);
    assert.equal(reevaluated.length, 3, 'each approved day is re-evaluated');
    assert.deepEqual((await auditOf(approved.requestUid)).map((a) => [a.action, a.after_status, a.actor_uid]),
      [['submit', 'pending_checker', staff], ['verify', 'pending_director', boss], ['approve', 'approved', boss]]);

    await assert.rejects(() => service.decide(admin, approved.requestUid, approve), (e) => e.status === 409);
    // the same days cannot be asked for again once they are approved
    await assert.rejects(() => service.submit(me, { ...base, startDate: '2026-10-06', endDate: '2026-10-06' }), (e) => e.status === 409 && e.code === 'LEAVE_OVERLAP');
  });

  await t.test('two simultaneous decisions: exactly one wins, the other gets 409, one audit row', async () => {
    const r = await service.submit(me, { ...base, leaveType: 'personal', startDate: '2026-10-09', endDate: '2026-10-09' });
    const results = await Promise.allSettled([service.decide(admin, r.requestUid, approve), service.decide(admin, r.requestUid, approve)]);
    const won = results.filter((x) => x.status === 'fulfilled');
    const lost = results.filter((x) => x.status === 'rejected');
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.equal(lost[0].reason.status, 409);
    assert.equal((await repositories.leaveRequests.findByUid(r.requestUid)).status, 'pending_director');
    assert.deepEqual((await auditOf(r.requestUid)).map((a) => a.action), ['submit', 'verify']);
  });

  await t.test('a day row that cannot be written rolls the whole final decision back', async () => {
    const r = await service.submit(me, { ...base, leaveType: 'personal', startDate: '2026-10-14', endDate: '2026-10-15' });
    await service.decide(admin, r.requestUid, approve); // checker
    // a stray row appears for the second day after the clash check ran (e.g. another import)
    await pool.query(
      `INSERT INTO employee_leave_record (record_uid, employee_uid, leave_date, leave_type, day_part, day_fraction, review_status, approval_status,
         source_system, source_period, source_line, created_at, updated_at)
       VALUES (?, ?, '2026-10-15', 'personal', 'FULL', 1, 'candidate', 'approved', 'leave_request', '2026-10', 0, NOW(), NOW())`, [randomUUID(), staff],
    );
    const before = (await dayRows()).length;
    await assert.rejects(() => service.decide(admin, r.requestUid, approve), (e) => e.status === 409 && e.code === 'LEAVE_OVERLAP');
    assert.equal((await repositories.leaveRequests.findByUid(r.requestUid)).status, 'pending_director', 'the request stays waiting');
    assert.equal((await dayRows()).length, before, 'the first day row was rolled back, not left behind');
    assert.deepEqual((await auditOf(r.requestUid)).map((a) => a.action), ['submit', 'verify'], 'no approve audit row');
  });

  await t.test('a rejection writes no day rows; cancel is final and only for the owner', async () => {
    const rejected = await service.submit(me, { ...base, startDate: '2026-10-19', endDate: '2026-10-19' });
    const out = await service.decide(admin, rejected.requestUid, { action: 'reject', signature: SIG, note: 'ไม่ครบ' });
    assert.equal(out.request.status, 'rejected');
    assert.equal((await repositories.leaveRequests.findForm(rejected.requestUid)).checkerDecision, 'failed');

    const open = await service.submit(me, { ...base, startDate: '2026-10-20', endDate: '2026-10-20' });
    await assert.rejects(() => service.cancel(admin, open.requestUid), (e) => e.status === 404);
    assert.equal((await service.cancel(me, open.requestUid)).status, 'cancelled');
    await assert.rejects(() => service.cancel(me, open.requestUid), (e) => e.status === 409);
    await assert.rejects(() => service.decide(admin, open.requestUid, approve), (e) => e.status === 409);
    assert.equal((await repositories.leaveRequests.listActiveOverlapping(staff, '2026-10-20', '2026-10-20')).length, 0, 'a cancelled request no longer blocks the day');
    assert.deepEqual((await auditOf(open.requestUid)).map((a) => a.action), ['submit', 'cancel']);
    assert.ok((await dayRows()).every((row) => !String(row.leave_date).includes('2026-10-19')));
  });

  await t.test('the printed form renders from the database row', async () => {
    const form = await service.form(admin, approved.requestUid);
    const bytes = Buffer.isBuffer(form) ? form : form.buffer || form.pdf;
    assert.ok(Buffer.isBuffer(bytes) && bytes.subarray(0, 5).toString() === '%PDF-', 'a PDF came back');
  });
});

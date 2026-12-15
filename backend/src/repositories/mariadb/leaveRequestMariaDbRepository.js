const { randomUUID } = require('node:crypto');
const { mapRows } = require('./rowMapper');

const D = (column) => `DATE_FORMAT(${column}, '%Y-%m-%d')`;
const T = (column) => `DATE_FORMAT(${column}, '%Y-%m-%d %H:%i:%s')`;
// Signatures are deliberately not in the list/detail columns: they are large and only the printed form needs them.
const COLUMNS = `request_uid, employee_uid, leave_type, ${D('request_date')} AS request_date, ${D('start_date')} AS start_date,
  ${D('end_date')} AS end_date, day_part, days, reason, contact_address, contact_phone, status,
  checker_uid, checker_name, checker_position, checker_decision, checker_note, ${D('checker_date')} AS checker_date, ${T('checker_at')} AS checker_at,
  director_uid, director_name, director_position, director_decision, director_note, ${D('director_date')} AS director_date, ${T('director_at')} AS director_at,
  ${T('created_at')} AS created_at`;
const FORM_COLUMNS = `${COLUMNS}, requester_signature, checker_signature, director_signature`;

const shape = (row) => ({ ...row, days: Number(row.days) });
const isDuplicate = (error) => error && (error.code === 'ER_DUP_ENTRY' || error.errno === 1062);

function createLeaveRequestMariaDbRepository(pool) {
  return {
    async insert(request, audit, attachments = []) {
      const requestUid = randomUUID();
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query(
          `INSERT INTO leave_request (request_uid, employee_uid, leave_type, request_date, start_date, end_date, day_part, days, reason,
             contact_address, contact_phone, requester_signature, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
          [requestUid, request.employeeUid, request.leaveType, request.requestDate, request.startDate, request.endDate, request.dayPart,
            request.days, request.reason, request.contactAddress, request.contactPhone, request.requesterSignature, request.status],
        );
        for (const file of attachments) {
          await connection.query(
            `INSERT INTO leave_request_attachment (attachment_uid, request_uid, file_name, content_type, size_bytes, content, created_at)
             VALUES (?, ?, ?, ?, ?, ?, NOW())`,
            [randomUUID(), requestUid, file.fileName, file.contentType, file.sizeBytes, file.content],
          );
        }
        await connection.query(
          `INSERT INTO leave_request_audit (request_uid, actor_uid, action, before_status, after_status, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, NOW())`,
          [requestUid, audit.actorUid, audit.action, audit.beforeStatus, audit.afterStatus, audit.note],
        );
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
      return this.findByUid(requestUid);
    },

    async findByUid(requestUid) {
      const [rows] = await pool.query(`SELECT ${COLUMNS} FROM leave_request WHERE request_uid = ?`, [requestUid]);
      return rows.length ? shape(mapRows(rows)[0]) : null;
    },

    async findForm(requestUid) {
      const [rows] = await pool.query(`SELECT ${FORM_COLUMNS} FROM leave_request WHERE request_uid = ?`, [requestUid]);
      return rows.length ? shape(mapRows(rows)[0]) : null;
    },

    async listForEmployee(employeeUid) {
      const [rows] = await pool.query(
        `SELECT ${COLUMNS} FROM leave_request WHERE employee_uid = ? ORDER BY created_at DESC, request_uid LIMIT 200`, [employeeUid],
      );
      return mapRows(rows).map(shape);
    },

    async listByStatus(statuses) {
      const [rows] = await pool.query(
        `SELECT ${COLUMNS} FROM leave_request WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY created_at, request_uid LIMIT 500`, statuses,
      );
      return mapRows(rows).map(shape);
    },

    async listActiveOverlapping(employeeUid, start, end) {
      const [rows] = await pool.query(
        `SELECT ${COLUMNS} FROM leave_request
          WHERE employee_uid = ? AND status IN ('pending_checker', 'pending_director', 'approved') AND start_date <= ? AND end_date >= ?`,
        [employeeUid, end, start],
      );
      return mapRows(rows).map(shape);
    },

    async listAttachmentMeta(requestUids) {
      if (requestUids.length === 0) return [];
      const [rows] = await pool.query(
        `SELECT attachment_uid, request_uid, file_name, content_type, size_bytes FROM leave_request_attachment
          WHERE request_uid IN (${requestUids.map(() => '?').join(',')}) ORDER BY created_at, attachment_uid`, requestUids,
      );
      return mapRows(rows);
    },

    async getAttachment(requestUid, attachmentUid) {
      const [rows] = await pool.query(
        `SELECT attachment_uid, request_uid, file_name, content_type, size_bytes, content FROM leave_request_attachment
          WHERE request_uid = ? AND attachment_uid = ?`, [requestUid, attachmentUid],
      );
      return rows.length ? mapRows(rows)[0] : null;
    },

    /** One transition, its audit row and (final approval) its approved day rows in ONE transaction. */
    async applyTransition(requestUid, expectedStatus, patch, audit, records = []) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const sets = ['status = ?', 'updated_at = NOW()'];
        const params = [patch.status];
        for (const stage of ['checker', 'director']) {
          if (patch[`${stage}Uid`] === undefined) continue;
          sets.push(`${stage}_uid = ?`, `${stage}_name = ?`, `${stage}_position = ?`, `${stage}_decision = ?`, `${stage}_note = ?`,
            `${stage}_date = ?`, `${stage}_signature = ?`, `${stage}_at = NOW()`);
          params.push(patch[`${stage}Uid`], patch[`${stage}Name`], patch[`${stage}Position`], patch[`${stage}Decision`], patch[`${stage}Note`],
            patch[`${stage}Date`], patch[`${stage}Signature`]);
        }
        const [result] = await connection.query(
          `UPDATE leave_request SET ${sets.join(', ')} WHERE request_uid = ? AND status = ?`, [...params, requestUid, expectedStatus],
        );
        if (result.affectedRows !== 1) {
          await connection.rollback();
          return { conflict: true, reason: 'status' };
        }
        await connection.query(
          `INSERT INTO leave_request_audit (request_uid, actor_uid, action, before_status, after_status, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, NOW())`,
          [requestUid, audit.actorUid, audit.action, audit.beforeStatus, audit.afterStatus, audit.note],
        );
        for (const rec of records) {
          await connection.query(
            `INSERT INTO employee_leave_record
               (record_uid, employee_uid, leave_date, leave_type, day_part, day_fraction, review_status, review_reason,
                approval_status, source_system, source_period, source_line, reviewed_by_uid, reviewed_at, review_note, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'candidate', NULL, 'approved', ?, ?, 0, ?, NOW(), ?, NOW(), NOW())`,
            [randomUUID(), rec.employeeUid, rec.leaveDate, rec.leaveType, rec.dayPart, rec.dayFraction,
              rec.sourceSystem, rec.sourcePeriod, rec.reviewedByUid, rec.reviewNote],
          );
        }
        await connection.commit();
        return { conflict: false };
      } catch (error) {
        await connection.rollback();
        if (isDuplicate(error)) return { conflict: true, reason: 'duplicate' };
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}

module.exports = { createLeaveRequestMariaDbRepository };

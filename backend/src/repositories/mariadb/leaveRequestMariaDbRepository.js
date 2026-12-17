const { randomUUID } = require('node:crypto');
const { mapRows } = require('./rowMapper');

const D = (column) => `DATE_FORMAT(${column}, '%Y-%m-%d')`;
const T = (column) => `DATE_FORMAT(${column}, '%Y-%m-%d %H:%i:%s')`;
// Signatures are deliberately not in the list/detail columns: they are large and only the printed form needs them.
const COLUMNS = `request_uid, employee_uid, leave_type, ${D('request_date')} AS request_date, ${D('start_date')} AS start_date,
  ${D('end_date')} AS end_date, day_part, days, reason, contact_address, contact_phone, status, current_stage,
  checker_uid, checker_name, checker_position, checker_decision, checker_note, ${D('checker_date')} AS checker_date, ${T('checker_at')} AS checker_at,
  director_uid, director_name, director_position, director_decision, director_note, ${D('director_date')} AS director_date, ${T('director_at')} AS director_at,
  ${T('created_at')} AS created_at`;
const FORM_COLUMNS = `${COLUMNS}, requester_signature, checker_signature, director_signature`;

const shape = (row) => ({ ...row, days: Number(row.days) });
const isDuplicate = (error) => error && (error.code === 'ER_DUP_ENTRY' || error.errno === 1062);

function createLeaveRequestMariaDbRepository(pool) {
  return {
    async insert(request, audit, attachments = [], stages = []) {
      const requestUid = randomUUID();
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query(
          `INSERT INTO leave_request (request_uid, employee_uid, leave_type, request_date, start_date, end_date, day_part, days, reason,
             contact_address, contact_phone, requester_signature, status, current_stage, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
          [requestUid, request.employeeUid, request.leaveType, request.requestDate, request.startDate, request.endDate, request.dayPart,
            request.days, request.reason, request.contactAddress, request.contactPhone, request.requesterSignature, request.status,
            request.currentStage === undefined ? null : request.currentStage],
        );
        for (const stage of stages) {
          await connection.query(
            `INSERT INTO leave_request_stage (request_uid, stage_no, role_code, assignee_uid, assignee_name, assignee_position)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [requestUid, stage.stageNo, stage.roleCode, stage.assigneeUid, stage.assigneeName, stage.assigneePosition],
          );
        }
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

    /** The committee snapshot and decisions of each request, ordered by stage. Signatures only when `withSignatures`. */
    async listStages(requestUids, withSignatures = false) {
      if (requestUids.length === 0) return [];
      const [rows] = await pool.query(
        `SELECT request_uid, stage_no, role_code, assignee_uid, assignee_name, assignee_position, decision, note, signer_uid, signer_name,
                signer_position, ${D('decision_date')} AS decision_date, ${T('decided_at')} AS decided_at${withSignatures ? ', signature' : ''}
           FROM leave_request_stage WHERE request_uid IN (${requestUids.map(() => '?').join(',')}) ORDER BY request_uid, stage_no`, requestUids,
      );
      return mapRows(rows);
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
          WHERE employee_uid = ? AND status IN ('pending', 'pending_checker', 'pending_director', 'approved') AND start_date <= ? AND end_date >= ?`,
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

    /**
     * One transition, its stage decision, its audit row and (final approval) its approved day rows in ONE transaction.
     * `expected` is a status string or { status, currentStage }: the update only applies while the request is still there.
     */
    async applyTransition(requestUid, expected, patch, audit, records = [], stageUpdate = null) {
      const want = typeof expected === 'string' ? { status: expected } : expected;
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const sets = ['status = ?', 'updated_at = NOW()'];
        const params = [patch.status];
        if (patch.currentStage !== undefined) { sets.push('current_stage = ?'); params.push(patch.currentStage); }
        for (const stage of ['checker', 'director']) {
          if (patch[`${stage}Uid`] === undefined) continue;
          sets.push(`${stage}_uid = ?`, `${stage}_name = ?`, `${stage}_position = ?`, `${stage}_decision = ?`, `${stage}_note = ?`,
            `${stage}_date = ?`, `${stage}_signature = ?`, `${stage}_at = NOW()`);
          params.push(patch[`${stage}Uid`], patch[`${stage}Name`], patch[`${stage}Position`], patch[`${stage}Decision`], patch[`${stage}Note`],
            patch[`${stage}Date`], patch[`${stage}Signature`]);
        }
        const guard = want.currentStage === undefined ? 'status = ?' : 'status = ? AND current_stage <=> ?';
        const guardParams = want.currentStage === undefined ? [want.status] : [want.status, want.currentStage];
        const [result] = await connection.query(
          `UPDATE leave_request SET ${sets.join(', ')} WHERE request_uid = ? AND ${guard}`, [...params, requestUid, ...guardParams],
        );
        if (result.affectedRows !== 1) {
          await connection.rollback();
          return { conflict: true, reason: 'status' };
        }
        if (stageUpdate) {
          await connection.query(
            `UPDATE leave_request_stage SET decision = ?, note = ?, signer_uid = ?, signer_name = ?, signer_position = ?,
                    decision_date = ?, decided_at = NOW(), signature = ? WHERE request_uid = ? AND stage_no = ? AND decision IS NULL`,
            [stageUpdate.decision, stageUpdate.note, stageUpdate.signerUid, stageUpdate.signerName, stageUpdate.signerPosition,
              stageUpdate.decisionDate, stageUpdate.signature, requestUid, stageUpdate.stageNo],
          );
        }
        await connection.query(
          `INSERT INTO leave_request_audit (request_uid, actor_uid, action, stage_no, before_status, after_status, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
          [requestUid, audit.actorUid, audit.action, audit.stageNo === undefined ? null : audit.stageNo, audit.beforeStatus, audit.afterStatus, audit.note],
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

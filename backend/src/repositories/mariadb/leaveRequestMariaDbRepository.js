const { randomUUID } = require('node:crypto');
const { mapRows } = require('./rowMapper');

const COLUMNS = `request_uid, employee_uid, leave_type, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date,
  DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date, day_part, days, reason, status,
  checker_uid, checker_decision, checker_note, DATE_FORMAT(checker_at, '%Y-%m-%d %H:%i:%s') AS checker_at,
  director_uid, director_decision, director_note, DATE_FORMAT(director_at, '%Y-%m-%d %H:%i:%s') AS director_at,
  DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at`;

const shape = (row) => ({ ...row, days: Number(row.days) });
const isDuplicate = (error) => error && (error.code === 'ER_DUP_ENTRY' || error.errno === 1062);

function createLeaveRequestMariaDbRepository(pool) {
  return {
    async insert(request, audit) {
      const requestUid = randomUUID();
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query(
          `INSERT INTO leave_request (request_uid, employee_uid, leave_type, start_date, end_date, day_part, days, reason, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
          [requestUid, request.employeeUid, request.leaveType, request.startDate, request.endDate, request.dayPart,
            request.days, request.reason, request.status],
        );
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

    /** One transition, its audit row and (final approval) its approved day rows in ONE transaction. */
    async applyTransition(requestUid, expectedStatus, patch, audit, records = []) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const sets = ['status = ?', 'updated_at = NOW()'];
        const params = [patch.status];
        if (patch.checkerUid !== undefined) {
          sets.push('checker_uid = ?', 'checker_decision = ?', 'checker_note = ?', 'checker_at = NOW()');
          params.push(patch.checkerUid, patch.checkerDecision, patch.checkerNote);
        }
        if (patch.directorUid !== undefined) {
          sets.push('director_uid = ?', 'director_decision = ?', 'director_note = ?', 'director_at = NOW()');
          params.push(patch.directorUid, patch.directorDecision, patch.directorNote);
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

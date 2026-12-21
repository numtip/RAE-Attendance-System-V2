const { publicFields } = require('../employeeMapper');
const { mapRow, mapRows } = require('./rowMapper');

const isDuplicate = (error) => error && (error.code === 'ER_DUP_ENTRY' || error.errno === 1062);
const COLUMN = {
  employeeId: 'employee_id', titleTh: 'title_th', firstNameTh: 'first_name_th', lastNameTh: 'last_name_th',
  email: 'email', department: 'department', position: 'position', role: 'role',
  attendanceExempt: 'attendance_exempt', endDate: 'end_date', status: 'status',
};
const coded = (code, message) => Object.assign(new Error(message), { code });

/** A duplicate key on employee_id or email becomes a coded error the service turns into a 409. */
function duplicateError(error) {
  const field = /uk_employees_email|email/i.test(error.sqlMessage || error.message) ? 'email' : 'employeeId';
  const wrapped = new Error(`${field} is already used`);
  wrapped.code = 'EMPLOYEE_DUPLICATE';
  wrapped.field = field;
  return wrapped;
}

function createEmployeeMariaDbRepository(pool) {
  return {
    /** Owner adds a person: the row and its audit row are written in ONE transaction. Role is always `user`. */
    async createPerson(person, actorUid) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query(
          `INSERT INTO employees (employee_uid, employee_id, title_th, first_name_th, last_name_th, email, department,
                                  position, employee_type, status, role, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'user', NOW(), NOW())`,
          [person.employeeUid, person.employeeId, person.titleTh, person.firstNameTh, person.lastNameTh, person.email,
            person.department, person.position, person.employeeType],
        );
        const { employeeUid, ...after } = person;
        await connection.query(
          `INSERT INTO employee_admin_audit (employee_uid, action, actor_uid, before_json, after_json, created_at)
           VALUES (?, 'create', ?, NULL, ?, NOW())`, [employeeUid, actorUid, JSON.stringify(after)],
        );
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw isDuplicate(error) ? duplicateError(error) : error;
      } finally {
        connection.release();
      }
    },

    /**
     * Owner edits identity fields (code, title, names, email, department, position). Only fields that really change are
     * written and audited (before/after). Returns the changed field names, or null when the person does not exist.
     */
    async updatePerson(employeeUid, fields, actorUid) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [rows] = await connection.query(
          `SELECT employee_id, title_th, first_name_th, last_name_th, email, department, position, role, attendance_exempt, status,
                  DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date
             FROM employees WHERE employee_uid = ? FOR UPDATE`, [employeeUid],
        );
        if (!rows[0]) { await connection.rollback(); return null; }
        const before = {};
        const after = {};
        for (const [field, value] of Object.entries(fields)) {
          const current = rows[0][COLUMN[field]] ?? null;
          if (current !== value) { before[field] = current; after[field] = value; }
        }
        // An end date closes the account and clearing it opens it again: the status always follows the date.
        if ('endDate' in after) {
          if (['admin', 'manager'].includes(rows[0].role)) throw coded('EMPLOYEE_ROLE_PROTECTED', 'This account is not closed here');
          const [seat] = after.endDate
            ? await connection.query('SELECT 1 FROM leave_approval_committee WHERE employee_uid = ? LIMIT 1', [employeeUid]) : [[]];
          if (seat.length) throw coded('EMPLOYEE_HOLDS_SEAT', 'This person still holds an approval seat');
          before.status = rows[0].status;
          after.status = after.endDate ? 'resigned' : 'active';
        }
        const changed = Object.keys(after);
        // Admin and manager roles carry their own grants and are never moved by this screen.
        if ('role' in after && ['admin', 'manager'].includes(rows[0].role)) throw coded('EMPLOYEE_ROLE_PROTECTED', 'This role is not changed here');
        // An approved SSO link keeps the e-mail it was approved with (ADR-004); changing it would lock the person out.
        if ('email' in after) {
          const [linked] = await connection.query(
            "SELECT 1 FROM employee_identity_links WHERE employee_uid = ? AND status = 'approved' AND email_snapshot IS NOT NULL LIMIT 1", [employeeUid],
          );
          if (linked.length) throw coded('EMPLOYEE_EMAIL_LINKED', 'E-mail is bound to an approved SSO link');
        }
        if (changed.length) {
          await connection.query(
            `UPDATE employees SET ${changed.map((f) => `${COLUMN[f]} = ?`).join(', ')}, updated_at = NOW() WHERE employee_uid = ?`,
            [...changed.map((f) => after[f]), employeeUid],
          );
          // Token refresh does not look at the status, so an open session has to end here.
          if (after.endDate) {
            await connection.query('UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP() WHERE employee_uid = ? AND revoked_at IS NULL', [employeeUid]);
          }
          // An executive sees the whole organization only through this grant; give it once, in the same transaction.
          const audited = { ...after };
          if (after.role === 'executive') {
            const [grant] = await connection.query(
              `INSERT INTO authorization_grants (employee_uid, role, scope_type, org_unit_code, created_at, updated_at)
               SELECT ?, 'EXECUTIVE', 'organization', NULL, NOW(), NOW() FROM DUAL
                WHERE NOT EXISTS (SELECT 1 FROM authorization_grants WHERE employee_uid = ? AND role = 'EXECUTIVE' AND scope_type = 'organization')`,
              [employeeUid, employeeUid],
            );
            audited.organizationGrantAdded = grant.affectedRows > 0;
          }
          await connection.query(
            `INSERT INTO employee_admin_audit (employee_uid, action, actor_uid, before_json, after_json, created_at)
             VALUES (?, 'update', ?, ?, ?, NOW())`, [employeeUid, actorUid, JSON.stringify(before), JSON.stringify(audited)],
          );
        }
        await connection.commit();
        return changed;
      } catch (error) {
        await connection.rollback();
        throw isDuplicate(error) ? duplicateError(error) : error;
      } finally {
        connection.release();
      }
    },

    async findByEmail(email) {
      const [rows] = await pool.query(
        `SELECT employee_uid, employee_id, title_th, first_name_th, last_name_th, first_name_en, last_name_en,
                email, password_hash, last_login, login_attempts, locked_until, phone, department,
                position, employee_type, hire_date, status, role, created_at, updated_at
         FROM employees WHERE email = ? LIMIT 1`,
        [email],
      );
      return mapRow(rows[0]);
    },

    async findByEmployeeId(employeeId) {
      const normalized = String(employeeId || '').trim();
      if (!normalized) return null;
      const [rows] = await pool.query(
        `SELECT employee_uid, employee_id, title_th, first_name_th, last_name_th, first_name_en, last_name_en,
                email, password_hash, last_login, login_attempts, locked_until, phone, department,
                position, employee_type, hire_date, status, role, created_at, updated_at,
                DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date
         FROM employees WHERE employee_id = ? LIMIT 1`,
        [normalized],
      );
      return mapRow(rows[0]);
    },

    async findByUid(employeeUid) {
      const [rows] = await pool.query(
        `SELECT employee_uid, employee_id, title_th, first_name_th, last_name_th, email, department,
                position, employee_type, status, role, attendance_exempt,
                DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date
         FROM employees WHERE employee_uid = ? LIMIT 1`,
        [employeeUid],
      );
      const row = mapRow(rows[0]);
      return row ? publicFields(row) : null;
    },

    /** What the leave-entitlement engine needs about a person (hire date is not part of the public profile). */
    async getLeaveFacts(employeeUid) {
      const [rows] = await pool.query(
        `SELECT employee_uid, employee_id, employee_type, status, DATE_FORMAT(hire_date, '%Y-%m-%d') AS hire_date
           FROM employees WHERE employee_uid = ? LIMIT 1`,
        [employeeUid],
      );
      const row = mapRow(rows[0]);
      return row ? { employeeUid: row.employeeUid, employeeId: row.employeeId, employeeType: row.employeeType, status: row.status, hireDate: row.hireDate ?? null } : null;
    },

    /** Same facts as getLeaveFacts for many people in ONE query; unknown uids are omitted. */
    async listLeaveFacts(employeeUids) {
      if (!employeeUids.length) return [];
      const [rows] = await pool.query(
        `SELECT employee_uid, employee_id, employee_type, status, DATE_FORMAT(hire_date, '%Y-%m-%d') AS hire_date
           FROM employees WHERE employee_uid IN (?)`,
        [employeeUids],
      );
      return rows.map(mapRow).map((row) => ({ employeeUid: row.employeeUid, employeeId: row.employeeId, employeeType: row.employeeType, status: row.status, hireDate: row.hireDate ?? null }));
    },

    /**
     * Profile fields only (title, display name, position, department, type, status, role). Never touches
     * credentials, email, identifiers or login counters. Returns true when a row matched.
     */
    async updateProfile(employeeUid, fields, actorUid = null) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [rows] = await connection.query('SELECT role FROM employees WHERE employee_uid = ? FOR UPDATE', [employeeUid]);
        if (!rows[0]) { await connection.rollback(); return false; }
        await connection.query(
          `UPDATE employees
              SET title_th = ?, first_name_th = ?, last_name_th = ?, position = ?, department = ?,
                  employee_type = ?, status = ?, role = ?, updated_at = NOW()
            WHERE employee_uid = ?`,
          [fields.titleTh, fields.firstNameTh, fields.lastNameTh, fields.position, fields.department,
            fields.employeeType, fields.status, fields.role, employeeUid],
        );
        // Every role change leaves a trail; the personnel import passes the operator it already authenticated.
        if (actorUid && rows[0].role !== fields.role) {
          await connection.query(
            `INSERT INTO employee_admin_audit (employee_uid, action, actor_uid, before_json, after_json, created_at)
             VALUES (?, 'update', ?, ?, ?, NOW())`,
            [employeeUid, actorUid, JSON.stringify({ role: rows[0].role }), JSON.stringify({ role: fields.role, source: 'profile_import' })],
          );
        }
        await connection.commit();
        return true;
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    },

    async list() {
      const [rows] = await pool.query(
        `SELECT employee_uid, employee_id, title_th, first_name_th, last_name_th, email, department,
                position, employee_type, status, role, attendance_exempt,
                DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date
         FROM employees ORDER BY employee_id`,
      );
      return mapRows(rows).map(publicFields);
    },

    async recordFailedLogin(employeeUid, { maxAttempts, lockMs }) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [rows] = await connection.query(
          `SELECT login_attempts, locked_until
           FROM employees WHERE employee_uid = ? FOR UPDATE`,
          [employeeUid],
        );
        const current = rows[0];
        if (!current) {
          await connection.rollback();
          return { updated: false };
        }
        const lockedUntil = current.locked_until ? new Date(current.locked_until).getTime() : null;
        const nowMs = Date.now();
        if (lockedUntil != null && lockedUntil > nowMs) {
          await connection.rollback();
          return { updated: false, locked: true, loginAttempts: current.login_attempts || 0 };
        }
        const attempts = (lockedUntil != null && lockedUntil <= nowMs ? 0 : (current.login_attempts || 0)) + 1;
        const nextLock = attempts >= maxAttempts ? new Date(nowMs + lockMs) : null;
        await connection.query(
          `UPDATE employees SET login_attempts = ?, locked_until = ? WHERE employee_uid = ?`,
          [attempts, nextLock, employeeUid],
        );
        await connection.commit();
        return { updated: true, locked: Boolean(nextLock), loginAttempts: attempts };
      } catch (error) {
        try { await connection.rollback(); } catch { /* the original error is the one to surface */ }
        throw error;
      } finally {
        connection.release();
      }
    },

    async clearLoginAttempts(employeeUid) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [rows] = await connection.query(
          `SELECT locked_until FROM employees WHERE employee_uid = ? FOR UPDATE`,
          [employeeUid],
        );
        const current = rows[0];
        if (!current) {
          await connection.rollback();
          return false;
        }
        const lockedUntil = current.locked_until ? new Date(current.locked_until).getTime() : null;
        if (lockedUntil != null && lockedUntil > Date.now()) {
          await connection.rollback();
          return false;
        }
        await connection.query(
          `UPDATE employees SET login_attempts = 0, locked_until = NULL WHERE employee_uid = ?`,
          [employeeUid],
        );
        await connection.commit();
        return true;
      } catch (error) {
        try { await connection.rollback(); } catch { /* the original error is the one to surface */ }
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}

module.exports = { createEmployeeMariaDbRepository };

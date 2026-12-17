const { mapRows } = require('./rowMapper');

const isDuplicate = (error) => error && (error.code === 'ER_DUP_ENTRY' || error.errno === 1062);

function createLeaveCommitteeMariaDbRepository(pool) {
  return {
    async list() {
      const [rows] = await pool.query('SELECT org_unit_code, role_code, employee_uid, updated_by_uid FROM leave_approval_committee ORDER BY org_unit_code, role_code');
      return mapRows(rows);
    },

    async listForUnit(orgUnitCode) {
      const [rows] = await pool.query(
        'SELECT org_unit_code, role_code, employee_uid, updated_by_uid FROM leave_approval_committee WHERE org_unit_code = ?', [orgUnitCode],
      );
      return mapRows(rows);
    },

    /**
     * Make a unit's committee exactly `assignments` ({ roleCode: employeeUid | null }) in ONE transaction, auditing each
     * change. The unique keys (one person per role, one role per person, per unit) are checked by the database as well:
     * a person moving from one role to another is done by clearing the old role first.
     */
    async replaceUnit(orgUnitCode, assignments, actorUid) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [current] = await connection.query('SELECT role_code, employee_uid FROM leave_approval_committee WHERE org_unit_code = ? FOR UPDATE', [orgUnitCode]);
        const before = new Map(current.map((r) => [r.role_code, r.employee_uid]));
        const changes = [];
        for (const [roleCode, employeeUid] of Object.entries(assignments)) {
          const was = before.get(roleCode) || null;
          const now = employeeUid || null;
          if (was !== now) changes.push({ roleCode, beforeUid: was, afterUid: now });
        }
        for (const c of changes.filter((x) => x.afterUid === null || x.beforeUid !== null)) {
          await connection.query('DELETE FROM leave_approval_committee WHERE org_unit_code = ? AND role_code = ?', [orgUnitCode, c.roleCode]);
        }
        for (const c of changes.filter((x) => x.afterUid !== null)) {
          await connection.query(
            `INSERT INTO leave_approval_committee (org_unit_code, role_code, employee_uid, updated_by_uid, created_at, updated_at)
             VALUES (?, ?, ?, ?, NOW(), NOW())`, [orgUnitCode, c.roleCode, c.afterUid, actorUid],
          );
        }
        for (const c of changes) {
          await connection.query(
            `INSERT INTO leave_approval_committee_audit (org_unit_code, role_code, before_uid, after_uid, actor_uid, created_at)
             VALUES (?, ?, ?, ?, ?, NOW())`, [orgUnitCode, c.roleCode, c.beforeUid, c.afterUid, actorUid],
          );
        }
        await connection.commit();
        return changes;
      } catch (error) {
        await connection.rollback();
        if (isDuplicate(error)) { const e = new Error('a person can hold only one committee role in a unit'); e.code = 'COMMITTEE_DUPLICATE'; throw e; }
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}

module.exports = { createLeaveCommitteeMariaDbRepository };

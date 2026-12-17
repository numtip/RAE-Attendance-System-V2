/** In-memory twin of the MariaDB committee repository (fixture data source and unit tests). */
class LeaveCommitteeRepository {
  constructor() {
    this.rows = []; // { orgUnitCode, roleCode, employeeUid, updatedByUid }
    this.auditRows = [];
  }

  async list() {
    return this.rows.map((r) => ({ ...r }));
  }

  async listForUnit(orgUnitCode) {
    return this.rows.filter((r) => r.orgUnitCode === orgUnitCode).map((r) => ({ ...r }));
  }

  /**
   * Make a unit's committee exactly `assignments` ({ roleCode: employeeUid | null }) in one step, auditing every change.
   * Returns the changes written; an unchanged assignment writes nothing.
   */
  async replaceUnit(orgUnitCode, assignments, actorUid) {
    const changes = [];
    for (const [roleCode, employeeUid] of Object.entries(assignments)) {
      const existing = this.rows.find((r) => r.orgUnitCode === orgUnitCode && r.roleCode === roleCode);
      const before = existing ? existing.employeeUid : null;
      const after = employeeUid || null;
      if (before === after) continue;
      this.rows = this.rows.filter((r) => !(r.orgUnitCode === orgUnitCode && r.roleCode === roleCode));
      if (after) this.rows.push({ orgUnitCode, roleCode, employeeUid: after, updatedByUid: actorUid });
      this.auditRows.push({ orgUnitCode, roleCode, beforeUid: before, afterUid: after, actorUid });
      changes.push({ roleCode, beforeUid: before, afterUid: after });
    }
    return changes;
  }
}

module.exports = { LeaveCommitteeRepository };

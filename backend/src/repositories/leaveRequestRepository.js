const { randomUUID } = require('node:crypto');

const ACTIVE = ['pending_checker', 'pending_director', 'approved'];

/** In-memory twin of the MariaDB repository (fixture data source and unit tests). */
class LeaveRequestRepository {
  constructor(leaveRecords) {
    this.rows = [];
    this.auditRows = [];
    this.leaveRecords = leaveRecords; // the fixture leave-record repository, so an approval materialises day rows
  }

  async insert(request, audit) {
    const now = new Date().toISOString();
    const row = {
      requestUid: randomUUID(), checkerUid: null, checkerDecision: null, checkerNote: null, checkerAt: null,
      directorUid: null, directorDecision: null, directorNote: null, directorAt: null, createdAt: now, updatedAt: now, ...request,
    };
    this.rows.push(row);
    this.auditRows.push({ requestUid: row.requestUid, ...audit });
    return { ...row };
  }

  async findByUid(requestUid) {
    const row = this.rows.find((r) => r.requestUid === requestUid);
    return row ? { ...row } : null;
  }

  async listForEmployee(employeeUid) {
    return this.rows.filter((r) => r.employeeUid === employeeUid).map((r) => ({ ...r })).reverse();
  }

  async listByStatus(statuses) {
    return this.rows.filter((r) => statuses.includes(r.status)).map((r) => ({ ...r }));
  }

  /** Active (pending or approved) requests of one employee that touch [start, end]. */
  async listActiveOverlapping(employeeUid, start, end) {
    return this.rows
      .filter((r) => r.employeeUid === employeeUid && ACTIVE.includes(r.status) && r.startDate <= end && r.endDate >= start)
      .map((r) => ({ ...r }));
  }

  async audit(requestUid) {
    return this.auditRows.filter((a) => a.requestUid === requestUid);
  }

  /**
   * Apply one transition atomically: only if the request is still in `expectedStatus`, set the patch, append the
   * audit row and (for a final approval) the approved day rows. { conflict: true } changes nothing.
   */
  async applyTransition(requestUid, expectedStatus, patch, audit, records = []) {
    const row = this.rows.find((r) => r.requestUid === requestUid);
    if (!row || row.status !== expectedStatus) return { conflict: true, reason: 'status' };
    const clash = records.some((rec) => this.leaveRecords.records.some((e) => e.employeeUid === rec.employeeUid
      && e.leaveDate === rec.leaveDate && e.dayPart === rec.dayPart && e.sourceSystem === rec.sourceSystem));
    if (clash) return { conflict: true, reason: 'duplicate' };
    Object.assign(row, patch, { updatedAt: new Date().toISOString() });
    this.auditRows.push({ requestUid, ...audit });
    for (const rec of records) {
      this.leaveRecords.records.push({ recordUid: randomUUID(), ...rec });
    }
    return { conflict: false };
  }
}

module.exports = { LeaveRequestRepository, ACTIVE };

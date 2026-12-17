const { randomUUID } = require('node:crypto');

const ACTIVE = ['pending', 'pending_checker', 'pending_director', 'approved'];
const SIGNATURES = ['requesterSignature', 'checkerSignature', 'directorSignature'];
const light = (row) => { const copy = { ...row }; for (const k of SIGNATURES) delete copy[k]; return copy; };

/** In-memory twin of the MariaDB repository (fixture data source and unit tests). */
class LeaveRequestRepository {
  constructor(leaveRecords) {
    this.rows = [];
    this.files = [];
    this.auditRows = [];
    this.stageRows = [];
    this.leaveRecords = leaveRecords; // the fixture leave-record repository, so an approval materialises day rows
  }

  async insert(request, audit, attachments = [], stages = []) {
    const now = new Date().toISOString();
    const row = {
      requestUid: randomUUID(), currentStage: null, checkerUid: null, checkerName: null, checkerPosition: null, checkerDecision: null, checkerNote: null,
      checkerDate: null, checkerAt: null, checkerSignature: null, directorUid: null, directorName: null, directorPosition: null,
      directorDecision: null, directorNote: null, directorDate: null, directorAt: null, directorSignature: null, createdAt: now, updatedAt: now, ...request,
    };
    this.rows.push(row);
    this.auditRows.push({ requestUid: row.requestUid, stageNo: null, ...audit });
    for (const stage of stages) {
      this.stageRows.push({
        requestUid: row.requestUid, assigneeName: null, assigneePosition: null, decision: null, note: null, signerUid: null,
        signerName: null, signerPosition: null, decisionDate: null, decidedAt: null, signature: null, ...stage,
      });
    }
    for (const file of attachments) {
      this.files.push({ attachmentUid: randomUUID(), requestUid: row.requestUid, createdAt: now, ...file });
    }
    return light(row);
  }

  /** Without signatures (they are large and only the printed form needs them). */
  async findByUid(requestUid) {
    const row = this.rows.find((r) => r.requestUid === requestUid);
    return row ? light(row) : null;
  }

  /** Everything, signatures included — for the printed form only. */
  async findForm(requestUid) {
    const row = this.rows.find((r) => r.requestUid === requestUid);
    return row ? { ...row } : null;
  }

  /** The committee snapshot and decisions of each request, ordered by stage. Signatures only when `withSignatures`. */
  async listStages(requestUids, withSignatures = false) {
    return this.stageRows
      .filter((s) => requestUids.includes(s.requestUid))
      .sort((a, b) => a.requestUid.localeCompare(b.requestUid) || a.stageNo - b.stageNo)
      .map((s) => { const copy = { ...s }; if (!withSignatures) delete copy.signature; return copy; });
  }

  async listForEmployee(employeeUid) {
    return this.rows.filter((r) => r.employeeUid === employeeUid).map(light).reverse();
  }

  async listByStatus(statuses) {
    return this.rows.filter((r) => statuses.includes(r.status)).map(light);
  }

  /** Active (pending or approved) requests of one employee that touch [start, end]. */
  async listActiveOverlapping(employeeUid, start, end) {
    return this.rows
      .filter((r) => r.employeeUid === employeeUid && ACTIVE.includes(r.status) && r.startDate <= end && r.endDate >= start)
      .map(light);
  }

  /** Attachment metadata (never the bytes) grouped by request. */
  async listAttachmentMeta(requestUids) {
    return this.files.filter((f) => requestUids.includes(f.requestUid))
      .map(({ attachmentUid, requestUid, fileName, contentType, sizeBytes }) => ({ attachmentUid, requestUid, fileName, contentType, sizeBytes }));
  }

  async getAttachment(requestUid, attachmentUid) {
    const file = this.files.find((f) => f.requestUid === requestUid && f.attachmentUid === attachmentUid);
    return file ? { ...file } : null;
  }

  async audit(requestUid) {
    return this.auditRows.filter((a) => a.requestUid === requestUid);
  }

  /**
   * Apply one transition atomically: only if the request is still in the expected status (and, for a committee request,
   * still waiting at the expected stage), set the patch, record the stage decision, append the audit row and (for a final
   * approval) the approved day rows. `expected` is a status string or { status, currentStage }. { conflict: true } changes nothing.
   */
  async applyTransition(requestUid, expected, patch, audit, records = [], stageUpdate = null) {
    const row = this.rows.find((r) => r.requestUid === requestUid);
    const want = typeof expected === 'string' ? { status: expected } : expected;
    if (!row || row.status !== want.status || (want.currentStage !== undefined && row.currentStage !== want.currentStage)) return { conflict: true, reason: 'status' };
    const clash = records.some((rec) => this.leaveRecords.records.some((e) => e.employeeUid === rec.employeeUid
      && e.leaveDate === rec.leaveDate && e.dayPart === rec.dayPart && e.sourceSystem === rec.sourceSystem));
    if (clash) return { conflict: true, reason: 'duplicate' };
    Object.assign(row, patch, { updatedAt: new Date().toISOString() });
    if (stageUpdate) {
      const { stageNo, ...decision } = stageUpdate;
      Object.assign(this.stageRows.find((s) => s.requestUid === requestUid && s.stageNo === stageNo), decision, { decidedAt: new Date().toISOString() });
    }
    this.auditRows.push({ requestUid, stageNo: null, ...audit });
    for (const rec of records) {
      this.leaveRecords.records.push({ recordUid: randomUUID(), ...rec });
    }
    return { conflict: false };
  }
}

module.exports = { LeaveRequestRepository, ACTIVE };

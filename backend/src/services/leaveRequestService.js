const { HttpError } = require('../utils/httpError');
const { resolveScope } = require('./authorizationService');
const { bangkokDate } = require('./leaveEntitlementService');
const { reevaluateDay } = require('./leaveReviewService');
const { reportHelpers } = require('./reportService');
const { TYPE_LABEL, PART_LABEL } = require('./leaveLabels');

const TYPES = ['personal', 'sick', 'vacation'];
const PARTS = ['FULL', 'AM', 'PM'];
const ACTIONS = ['approve', 'reject'];
const MAX_NOTE = 200;
const MAX_SPAN_DAYS = 120; // one request cannot be a whole year of leave
const BACKDATE_DAYS = 90;
const FUTURE_DAYS = 366;
const SOURCE = 'leave_request';
const DAY_MS = 86400000;

const STATUS_LABEL = {
  pending_checker: 'รอผู้ตรวจสอบ',
  pending_director: 'รอผู้อำนวยการ',
  approved: 'อนุมัติแล้ว',
  rejected: 'ไม่อนุมัติ',
  cancelled: 'ยกเลิกแล้ว',
};
const bad = (message) => new HttpError(400, 'VALIDATION_ERROR', message);
const ms = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const shiftDate = (iso, days) => new Date(ms(iso) + days * DAY_MS).toISOString().slice(0, 10);
const spanDays = (a, b) => Math.round((ms(b) - ms(a)) / DAY_MS) + 1;

function realDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

function eachDate(start, end) {
  const out = [];
  for (let d = start; d <= end; d = shiftDate(d, 1)) out.push(d);
  return out;
}

/** True when two day-parts cannot both be taken on one day. */
const partsClash = (a, b) => a === 'FULL' || b === 'FULL' || a === b;

/**
 * Leave requests with a two-stage approval.
 *
 *   submit (any employee, for themself)  ->  pending_checker
 *   checker  (MANAGER whose org-unit scope covers the requester, or EXECUTIVE with an organization grant)
 *            approve = "verified" -> pending_director   |  reject = "failed" -> rejected
 *   director (EXECUTIVE with an organization grant, and not the person who checked)
 *            approve -> approved (day rows materialised, attendance re-read)  |  reject -> rejected
 *
 * Nobody decides their own request. A decision is always against the status the caller saw: a second click or a
 * second reviewer gets 409 and changes nothing. Day rows are written in the same transaction as the approval, so
 * a request can never be "approved" without the days that make it count — and never counts before it is approved.
 */
function createLeaveRequestService({ repositories, dayReevaluator, now = () => new Date() }) {
  const { thaiDate } = reportHelpers;

  async function holidayDates(start, end) {
    const repo = repositories.attendanceHolidays;
    if (!repo || typeof repo.listApproved !== 'function') return [];
    return (await repo.listApproved(start, end)).map((h) => String(h.date).slice(0, 10));
  }

  async function workingDates(start, end) {
    const holidays = await holidayDates(start, end);
    const off = new Set(holidays);
    return eachDate(start, end).filter((d) => {
      const wd = new Date(ms(d)).getUTCDay(); // 0 = Sunday
      return wd >= 1 && wd <= 5 && !off.has(d);
    });
  }

  function parse(input, today) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('a JSON object is required');
    const known = ['leaveType', 'startDate', 'endDate', 'dayPart', 'reason'];
    const unknown = Object.keys(input).filter((k) => !known.includes(k));
    if (unknown.length) throw bad(`unknown field: ${unknown[0]}`);
    if (!TYPES.includes(input.leaveType)) throw bad('leaveType must be personal, sick or vacation');
    for (const f of ['startDate', 'endDate']) {
      if (typeof input[f] !== 'string' || !realDate(input[f])) throw bad(`${f} must be a real date as YYYY-MM-DD`);
    }
    if (input.startDate > input.endDate) throw bad('endDate cannot be before startDate');
    if (spanDays(input.startDate, input.endDate) > MAX_SPAN_DAYS) throw bad(`a request can cover at most ${MAX_SPAN_DAYS} calendar days`);
    if (input.startDate < shiftDate(today, -BACKDATE_DAYS)) throw bad(`leave older than ${BACKDATE_DAYS} days cannot be requested here`);
    if (input.startDate > shiftDate(today, FUTURE_DAYS)) throw bad('startDate is too far in the future');
    const dayPart = input.dayPart === undefined ? 'FULL' : input.dayPart;
    if (!PARTS.includes(dayPart)) throw bad('dayPart must be FULL, AM or PM');
    if (dayPart !== 'FULL' && input.startDate !== input.endDate) throw bad('a half-day request must be a single day');
    let reason = null;
    if (input.reason !== undefined && input.reason !== null) {
      if (typeof input.reason !== 'string') throw bad('reason must be text');
      reason = input.reason.trim() || null;
      if (reason && reason.length > MAX_NOTE) throw bad(`reason is longer than ${MAX_NOTE} characters`);
    }
    return { leaveType: input.leaveType, startDate: input.startDate, endDate: input.endDate, dayPart, reason };
  }

  /** The caller's power over one request, resolved on the server (the SPA hiding a button is not a control). */
  async function powers(auth, request) {
    const scope = await resolveScope(auth, repositories, 'data');
    const own = request.employeeUid === auth.employeeUid;
    const covers = scope.all || scope.uids.has(request.employeeUid);
    const isManager = scope.role === 'MANAGER' && scope.broad && covers;
    return {
      canCheck: !own && (scope.all || isManager),
      canDecide: !own && scope.all && request.checkerUid !== auth.employeeUid,
      scope,
    };
  }

  function present(request, employees, auth) {
    const employee = employees.get(request.employeeUid);
    const name = (uid) => { const e = employees.get(uid); return e ? `${e.firstNameTh} ${e.lastNameTh}`.trim() : null; };
    return {
      requestUid: request.requestUid,
      employeeUid: request.employeeUid,
      employeeId: employee ? employee.employeeId : null,
      employeeName: employee ? `${employee.firstNameTh} ${employee.lastNameTh}`.trim() : null,
      leaveType: request.leaveType,
      typeLabel: TYPE_LABEL[request.leaveType] || request.leaveType,
      startDate: request.startDate,
      endDate: request.endDate,
      dateLabel: request.startDate === request.endDate ? thaiDate(request.startDate) : `${thaiDate(request.startDate)} – ${thaiDate(request.endDate)}`,
      dayPart: request.dayPart,
      partLabel: PART_LABEL[request.dayPart] || request.dayPart,
      days: Number(request.days),
      reason: request.reason || null,
      status: request.status,
      statusLabel: STATUS_LABEL[request.status] || request.status,
      createdAt: request.createdAt || null,
      checker: request.checkerDecision ? { name: name(request.checkerUid), decision: request.checkerDecision, note: request.checkerNote || null, at: request.checkerAt || null } : null,
      director: request.directorDecision ? { name: name(request.directorUid), decision: request.directorDecision, note: request.directorNote || null, at: request.directorAt || null } : null,
      mine: request.employeeUid === auth.employeeUid,
    };
  }

  const employeeMap = async () => new Map((await repositories.employees.list()).map((e) => [e.employeeUid, e]));
  const cleanNote = (value) => {
    if (value === undefined || value === null) return null;
    const note = String(value).trim();
    if (note.length > MAX_NOTE) throw bad(`note is longer than ${MAX_NOTE} characters`);
    return note || null;
  };

  async function assertNoClash(employeeUid, { startDate, endDate, dayPart }, dates) {
    const slots = new Map(dates.map((d) => [d, dayPart]));
    for (const other of await repositories.leaveRequests.listActiveOverlapping(employeeUid, startDate, endDate)) {
      for (const d of eachDate(other.startDate > startDate ? other.startDate : startDate, other.endDate < endDate ? other.endDate : endDate)) {
        if (slots.has(d) && partsClash(slots.get(d), other.dayPart)) throw new HttpError(409, 'LEAVE_OVERLAP', `There is already a leave request on ${d}`);
      }
    }
    const records = typeof repositories.leaveRecords?.listForEmployee === 'function' ? await repositories.leaveRecords.listForEmployee(employeeUid) : [];
    for (const r of records) {
      if (r.approvalStatus === 'rejected' || !slots.has(r.leaveDate)) continue;
      if (partsClash(slots.get(r.leaveDate), r.dayPart === 'UNKNOWN' ? 'FULL' : r.dayPart)) {
        throw new HttpError(409, 'LEAVE_OVERLAP', `Leave is already recorded on ${r.leaveDate}`);
      }
    }
  }

  return {
    async submit(auth, input) {
      const today = bangkokDate(now());
      const data = parse(input, today);
      const dates = await workingDates(data.startDate, data.endDate);
      if (dates.length === 0) throw bad('the dates contain no working day (weekend or holiday only)');
      await assertNoClash(auth.employeeUid, data, dates);
      const days = data.dayPart === 'FULL' ? dates.length : 0.5;
      const request = await repositories.leaveRequests.insert(
        { employeeUid: auth.employeeUid, ...data, days, status: 'pending_checker' },
        { actorUid: auth.employeeUid, action: 'submit', beforeStatus: null, afterStatus: 'pending_checker', note: null },
      );
      return present(request, await employeeMap(), auth);
    },

    async mine(auth) {
      const employees = await employeeMap();
      const rows = await repositories.leaveRequests.listForEmployee(auth.employeeUid);
      return { rows: rows.map((r) => present(r, employees, auth)) };
    },

    /** Requests the caller may decide right now, with the stage each one is at. */
    async inbox(auth, query = {}) {
      const stage = query.stage === undefined || query.stage === '' ? null : Number(query.stage);
      if (stage !== null && stage !== 0 && stage !== 1) throw bad('stage must be 0 or 1');
      const employees = await employeeMap();
      const pending = await repositories.leaveRequests.listByStatus(['pending_checker', 'pending_director']);
      const rows = [];
      const counts = { 0: 0, 1: 0 };
      for (const request of pending) {
        const p = await powers(auth, request);
        const at = request.status === 'pending_checker' ? 0 : 1;
        if (!(at === 0 ? p.canCheck : p.canDecide)) continue;
        counts[at] += 1;
        if (stage === null || stage === at) rows.push({ ...present(request, employees, auth), stage: at });
      }
      rows.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.requestUid.localeCompare(b.requestUid));
      return { stage, counts, rows };
    },

    async decide(auth, requestUid, body = {}) {
      if (!ACTIONS.includes(body.action)) throw bad('action must be approve or reject');
      const note = cleanNote(body.note);
      const request = await repositories.leaveRequests.findByUid(requestUid);
      if (!request) throw new HttpError(404, 'NOT_FOUND', 'Leave request was not found');
      if (request.employeeUid === auth.employeeUid) throw new HttpError(403, 'FORBIDDEN', 'You cannot decide your own request');
      if (request.status !== 'pending_checker' && request.status !== 'pending_director') {
        throw new HttpError(409, 'REQUEST_NOT_PENDING', 'This request is no longer waiting for a decision');
      }
      const p = await powers(auth, request);
      const approve = body.action === 'approve';
      let patch;
      let records = [];
      let audit;
      if (request.status === 'pending_checker') {
        if (!p.canCheck) throw new HttpError(403, 'FORBIDDEN', 'You cannot verify this request');
        patch = { status: approve ? 'pending_director' : 'rejected', checkerUid: auth.employeeUid, checkerDecision: approve ? 'verified' : 'failed', checkerNote: note };
        audit = { actorUid: auth.employeeUid, action: approve ? 'verify' : 'fail', beforeStatus: 'pending_checker', afterStatus: patch.status, note };
      } else {
        if (!p.canDecide) throw new HttpError(403, 'FORBIDDEN', 'Only an executive other than the checker can decide this request');
        patch = { status: approve ? 'approved' : 'rejected', directorUid: auth.employeeUid, directorDecision: approve ? 'approved' : 'rejected', directorNote: note };
        audit = { actorUid: auth.employeeUid, action: approve ? 'approve' : 'reject', beforeStatus: 'pending_director', afterStatus: patch.status, note };
        if (approve) {
          const dates = await workingDates(request.startDate, request.endDate);
          if (dates.length === 0) throw new HttpError(409, 'NO_WORKING_DAY', 'The dates no longer contain a working day');
          records = dates.map((leaveDate) => ({
            employeeUid: request.employeeUid, leaveDate, leaveType: request.leaveType, dayPart: request.dayPart,
            dayFraction: request.dayPart === 'FULL' ? 1 : 0.5, reviewStatus: 'candidate', reviewReason: null, approvalStatus: 'approved',
            sourceSystem: SOURCE, sourcePeriod: leaveDate.slice(0, 7), sourceLine: 0, reviewedByUid: auth.employeeUid, reviewNote: note,
          }));
        }
      }
      const outcome = await repositories.leaveRequests.applyTransition(request.requestUid, request.status, patch, audit, records);
      if (outcome.conflict) {
        throw new HttpError(409, outcome.reason === 'duplicate' ? 'LEAVE_OVERLAP' : 'REQUEST_NOT_PENDING',
          outcome.reason === 'duplicate' ? 'A leave record for one of these days already exists' : 'This request was decided by someone else');
      }
      const attendance = {};
      for (const rec of records) {
        const result = await reevaluateDay(dayReevaluator, auth, request.employeeUid, rec.leaveDate);
        attendance[result] = (attendance[result] || 0) + 1;
      }
      const fresh = await repositories.leaveRequests.findByUid(request.requestUid);
      return { request: present(fresh, await employeeMap(), auth), attendance };
    },

    async cancel(auth, requestUid) {
      const request = await repositories.leaveRequests.findByUid(requestUid);
      if (!request || request.employeeUid !== auth.employeeUid) throw new HttpError(404, 'NOT_FOUND', 'Leave request was not found');
      if (request.status !== 'pending_checker' && request.status !== 'pending_director') {
        throw new HttpError(409, 'REQUEST_NOT_PENDING', 'Only a request that is still waiting can be cancelled');
      }
      const outcome = await repositories.leaveRequests.applyTransition(
        request.requestUid, request.status, { status: 'cancelled' },
        { actorUid: auth.employeeUid, action: 'cancel', beforeStatus: request.status, afterStatus: 'cancelled', note: null },
      );
      if (outcome.conflict) throw new HttpError(409, 'REQUEST_NOT_PENDING', 'This request was decided before it could be cancelled');
      return present(await repositories.leaveRequests.findByUid(request.requestUid), await employeeMap(), auth);
    },
  };
}

module.exports = { createLeaveRequestService, STATUS_LABEL };

const { HttpError } = require('../utils/httpError');
const { resolveScope, canonicalRole, ROLES } = require('./authorizationService');
const { bangkokDate, createLeaveEntitlementService } = require('./leaveEntitlementService');
const { reevaluateDay } = require('./leaveReviewService');
const { reportHelpers } = require('./reportService');
const { parseSignature, parseAttachments } = require('../domain/leaveRequestFiles');
const { renderLeaveRequestPdf } = require('./export/leaveRequestPdf');
const { ORGANIZATION_NAME_TH } = require('../config/organization');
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
/** Only พนักงานส่วนงานจ้างเหมา use this system: university and department staff already have the MJU ERP leave system. */
const ELIGIBLE_EMPLOYEE_TYPE = 'contract';
const PHONE = /^[0-9+\-() ]{6,30}$/;
const THAI_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];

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
const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const fullName = (e) => (e ? [e.titleTh, e.firstNameTh, e.lastNameTh].filter(Boolean).join(' ') : null);
/** Thai fiscal year of a date: 1 Oct – 30 Sep, named by the Buddhist year it ends in. */
function fiscalYearOf(iso) {
  const [y, m] = iso.split('-').map(Number);
  const startYear = m >= 10 ? y : y - 1;
  return { be: startYear + 1 + 543, start: `${startYear}-10-01`, end: `${startYear + 1}-09-30` };
}
const thaiLong = (iso) => { if (!iso) return ''; const [y, m, d] = iso.split('-').map(Number); return `${d} ${THAI_MONTHS[m - 1]} ${y + 543}`; };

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
 * Leave requests for พนักงานส่วนงานจ้างเหมา, with a two-stage approval and the organisation's printed forms.
 *
 *   submit (an employee of type `contract`, for themself, with contact details and a drawn signature)
 *     -> pending_checker
 *   checker  approve = "verified" -> pending_director   |  reject = "failed" -> rejected
 *   director approve -> approved (day rows materialised, attendance re-read)  |  reject -> rejected
 *   Every decision carries the decider's own drawn signature; their name and position are captured at signing.
 *
 * Who may decide (owner decisions): an ADMIN may act at both stages; a MANAGER whose org-unit scope covers the
 * requester may act at the checker stage. EXECUTIVE approval is built but OFF (`executiveApproval`) until the owner
 * turns it on: with it on, an executive with an organization grant may act at both stages, and must then be a
 * different person at stage 2 than at stage 1. Nobody ever decides their own request.
 *
 * A decision is always against the status the caller saw: a second click or a second reviewer gets 409 and changes
 * nothing. Day rows are written in the same transaction as the approval, so a request can never be "approved"
 * without the days that make it count — and never counts before it is approved.
 */
function createLeaveRequestService({ repositories, dayReevaluator, now = () => new Date(), executiveApproval = false }) {
  const { thaiDate } = reportHelpers;
  const entitlement = createLeaveEntitlementService({ repositories, now });

  async function workingDates(start, end) {
    const repo = repositories.attendanceHolidays;
    const off = new Set(repo && typeof repo.listApproved === 'function' ? (await repo.listApproved(start, end)).map((h) => String(h.date).slice(0, 10)) : []);
    return eachDate(start, end).filter((d) => {
      const wd = new Date(ms(d)).getUTCDay(); // 0 = Sunday
      return wd >= 1 && wd <= 5 && !off.has(d);
    });
  }

  function parse(input, today) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('a JSON object is required');
    const known = ['leaveType', 'startDate', 'endDate', 'dayPart', 'reason', 'contactAddress', 'contactPhone', 'signature', 'attachments'];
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
    const contactAddress = typeof input.contactAddress === 'string' ? input.contactAddress.trim() : '';
    if (!contactAddress) throw bad('contactAddress is required');
    if (contactAddress.length > MAX_NOTE) throw bad(`contactAddress is longer than ${MAX_NOTE} characters`);
    const contactPhone = typeof input.contactPhone === 'string' ? input.contactPhone.trim() : '';
    if (!PHONE.test(contactPhone)) throw bad('contactPhone must be a phone number (digits, + - ( ) and spaces)');
    return {
      leaveType: input.leaveType, startDate: input.startDate, endDate: input.endDate, dayPart, reason, contactAddress, contactPhone,
      requesterSignature: parseSignature(input.signature, 'signature'), attachments: parseAttachments(input.attachments),
    };
  }

  /** What the caller may do with requests, resolved once per call on the server (the SPA hiding a button is not a control). */
  async function scopeOf(auth) {
    const role = canonicalRole(auth.role);
    const scope = await resolveScope(auth, repositories, 'data');
    return { role, admin: role === ROLES.ADMIN, scope };
  }
  function powersOf(auth, who, request) {
    const own = request.employeeUid === auth.employeeUid;
    const exec = executiveApproval && who.scope.all;
    const manager = who.role === ROLES.MANAGER && who.scope.broad && who.scope.uids.has(request.employeeUid);
    const canCheck = !own && (who.admin || exec || manager);
    // An admin may sign both stages; for anyone else the second signature must come from a different person.
    const canDecide = !own && (who.admin || exec) && (who.admin || request.checkerUid !== auth.employeeUid);
    return { own, canCheck, canDecide, canView: own || canCheck || canDecide };
  }

  async function present(requests, employees, auth) {
    const metas = requests.length ? await repositories.leaveRequests.listAttachmentMeta(requests.map((r) => r.requestUid)) : [];
    return requests.map((request) => {
      const employee = employees.get(request.employeeUid);
      return {
        requestUid: request.requestUid,
        employeeUid: request.employeeUid,
        employeeId: employee ? employee.employeeId : null,
        employeeName: fullName(employee),
        leaveType: request.leaveType,
        typeLabel: TYPE_LABEL[request.leaveType] || request.leaveType,
        startDate: request.startDate,
        endDate: request.endDate,
        dateLabel: request.startDate === request.endDate ? thaiDate(request.startDate) : `${thaiDate(request.startDate)} – ${thaiDate(request.endDate)}`,
        dayPart: request.dayPart,
        partLabel: PART_LABEL[request.dayPart] || request.dayPart,
        days: Number(request.days),
        reason: request.reason || null,
        contactAddress: request.contactAddress,
        contactPhone: request.contactPhone,
        status: request.status,
        statusLabel: STATUS_LABEL[request.status] || request.status,
        createdAt: request.createdAt || null,
        attachments: metas.filter((m) => m.requestUid === request.requestUid).map(({ attachmentUid, fileName, contentType, sizeBytes }) => ({ attachmentUid, fileName, contentType, sizeBytes })),
        checker: request.checkerDecision ? { name: request.checkerName, position: request.checkerPosition, decision: request.checkerDecision, note: request.checkerNote || null, at: request.checkerAt || null } : null,
        director: request.directorDecision ? { name: request.directorName, position: request.directorPosition, decision: request.directorDecision, note: request.directorNote || null, at: request.directorAt || null } : null,
        mine: request.employeeUid === auth.employeeUid,
      };
    });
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

  /** A signer's name and position as they are at the moment of signing. */
  async function signer(uid) {
    const e = await repositories.employees.findByUid(uid);
    return { name: fullName(e), position: e ? e.position || null : null };
  }

  return {
    async submit(auth, input) {
      const me = await repositories.employees.findByUid(auth.employeeUid);
      if (!me || me.employeeType !== ELIGIBLE_EMPLOYEE_TYPE || (me.status && me.status !== 'active')) {
        throw new HttpError(403, 'LEAVE_REQUEST_NOT_ELIGIBLE', 'Online leave requests are only for พนักงานส่วนงานจ้างเหมา; other staff use the MJU ERP');
      }
      const today = bangkokDate(now());
      const data = parse(input, today);
      const dates = await workingDates(data.startDate, data.endDate);
      if (dates.length === 0) throw bad('the dates contain no working day (weekend or holiday only)');
      await assertNoClash(auth.employeeUid, data, dates);
      const { attachments, ...fields } = data;
      const request = await repositories.leaveRequests.insert(
        { employeeUid: auth.employeeUid, ...fields, requestDate: today, days: data.dayPart === 'FULL' ? dates.length : 0.5, status: 'pending_checker' },
        { actorUid: auth.employeeUid, action: 'submit', beforeStatus: null, afterStatus: 'pending_checker', note: null },
        attachments,
      );
      return (await present([request], await employeeMap(), auth))[0];
    },

    async mine(auth) {
      const rows = await repositories.leaveRequests.listForEmployee(auth.employeeUid);
      return { rows: await present(rows, await employeeMap(), auth) };
    },

    /** Requests the caller may decide right now, with the stage each one is at. */
    async inbox(auth, query = {}) {
      const stage = query.stage === undefined || query.stage === '' ? null : Number(query.stage);
      if (stage !== null && stage !== 0 && stage !== 1) throw bad('stage must be 0 or 1');
      const who = await scopeOf(auth);
      const pending = await repositories.leaveRequests.listByStatus(['pending_checker', 'pending_director']);
      const counts = { 0: 0, 1: 0 };
      const mine = [];
      for (const request of pending) {
        const p = powersOf(auth, who, request);
        const at = request.status === 'pending_checker' ? 0 : 1;
        if (!(at === 0 ? p.canCheck : p.canDecide)) continue;
        counts[at] += 1;
        if (stage === null || stage === at) mine.push({ request, at });
      }
      mine.sort((a, b) => a.request.startDate.localeCompare(b.request.startDate) || a.request.requestUid.localeCompare(b.request.requestUid));
      const presented = await present(mine.map((m) => m.request), await employeeMap(), auth);
      return { stage, counts, rows: presented.map((row, i) => ({ ...row, stage: mine[i].at })) };
    },

    async decide(auth, requestUid, body = {}) {
      if (!body || typeof body !== 'object') throw bad('a JSON object is required');
      if (!ACTIONS.includes(body.action)) throw bad('action must be approve or reject');
      const note = cleanNote(body.note);
      const signature = parseSignature(body.signature, 'signature');
      const request = await repositories.leaveRequests.findByUid(requestUid);
      if (!request) throw new HttpError(404, 'NOT_FOUND', 'Leave request was not found');
      if (request.employeeUid === auth.employeeUid) throw new HttpError(403, 'FORBIDDEN', 'You cannot decide your own request');
      if (request.status !== 'pending_checker' && request.status !== 'pending_director') {
        throw new HttpError(409, 'REQUEST_NOT_PENDING', 'This request is no longer waiting for a decision');
      }
      const p = powersOf(auth, await scopeOf(auth), request);
      const approve = body.action === 'approve';
      const who = await signer(auth.employeeUid);
      const date = bangkokDate(now());
      let patch;
      let records = [];
      let audit;
      if (request.status === 'pending_checker') {
        if (!p.canCheck) throw new HttpError(403, 'FORBIDDEN', 'You cannot verify this request');
        patch = {
          status: approve ? 'pending_director' : 'rejected', checkerUid: auth.employeeUid, checkerName: who.name, checkerPosition: who.position,
          checkerDecision: approve ? 'verified' : 'failed', checkerNote: note, checkerDate: date, checkerSignature: signature,
        };
        audit = { actorUid: auth.employeeUid, action: approve ? 'verify' : 'fail', beforeStatus: 'pending_checker', afterStatus: patch.status, note };
      } else {
        if (!p.canDecide) throw new HttpError(403, 'FORBIDDEN', 'You cannot decide this request');
        patch = {
          status: approve ? 'approved' : 'rejected', directorUid: auth.employeeUid, directorName: who.name, directorPosition: who.position,
          directorDecision: approve ? 'approved' : 'rejected', directorNote: note, directorDate: date, directorSignature: signature,
        };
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
      return { request: (await present([fresh], await employeeMap(), auth))[0], attendance };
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
      return (await present([await repositories.leaveRequests.findByUid(request.requestUid)], await employeeMap(), auth))[0];
    },

    /** One attachment's bytes — for the requester and for anyone who can act on the request. */
    async attachment(auth, requestUid, attachmentUid) {
      const request = await repositories.leaveRequests.findByUid(requestUid);
      if (!request) throw new HttpError(404, 'NOT_FOUND', 'Leave request was not found');
      if (!powersOf(auth, await scopeOf(auth), request).canView) throw new HttpError(403, 'FORBIDDEN', 'This request is outside your scope');
      const file = await repositories.leaveRequests.getAttachment(requestUid, attachmentUid);
      if (!file) throw new HttpError(404, 'NOT_FOUND', 'Attachment was not found');
      return { fileName: file.fileName, contentType: file.contentType, content: Buffer.from(file.content) };
    },

    /** The printed form (PDF) for one request, with whatever signatures exist so far. */
    async form(auth, requestUid) {
      const full = await repositories.leaveRequests.findForm(requestUid);
      if (!full) throw new HttpError(404, 'NOT_FOUND', 'Leave request was not found');
      if (!powersOf(auth, await scopeOf(auth), full).canView) throw new HttpError(403, 'FORBIDDEN', 'This request is outside your scope');
      const employee = await repositories.employees.findByUid(full.employeeUid);
      const fy = fiscalYearOf(full.startDate);
      const png = (url) => (url ? Buffer.from(url.slice('data:image/png;base64,'.length), 'base64') : null);

      // Statistics: approved days of the same fiscal year taken BEFORE this request, this request, and the total.
      const records = typeof repositories.leaveRecords?.listForEmployee === 'function' ? await repositories.leaveRecords.listForEmployee(full.employeeUid) : [];
      const before = (type) => records
        .filter((r) => r.approvalStatus === 'approved' && r.leaveType === type && r.leaveDate >= fy.start && r.leaveDate < full.startDate && typeof r.dayFraction === 'number')
        .reduce((sum, r) => sum + r.dayFraction, 0);
      const row = (label, type) => {
        const used = before(type);
        const here = full.leaveType === type ? Number(full.days) : 0;
        return [label, fmt(used), here ? fmt(here) : '', fmt(used + here)];
      };
      const vacationUsed = before('vacation');
      const earlier = (await repositories.leaveRequests.listForEmployee(full.employeeUid))
        .filter((r) => r.status === 'approved' && r.leaveType === full.leaveType && r.endDate < full.startDate && r.requestUid !== full.requestUid)
        .sort((a, b) => b.endDate.localeCompare(a.endDate))[0];

      let entitlementDays = null;
      if (full.leaveType === 'vacation') {
        try {
          const vacation = (await entitlement.balance(full.employeeUid, fy.be)).find((r) => r.leaveType === 'vacation');
          if (vacation && vacation.available) entitlementDays = fmt(Number(vacation.totalDays));
        } catch { entitlementDays = null; } // no verified entitlement: the line stays blank rather than guessing
      }
      const [y, m, d] = full.requestDate.split('-').map(Number);
      const stageView = (prefix) => ({
        name: full[`${prefix}Name`] || null, position: full[`${prefix}Position`] || null, note: full[`${prefix}Note`] || null,
        decision: full[`${prefix}Decision`] || null, dateLabel: full[`${prefix}Date`] ? thaiLong(full[`${prefix}Date`]) : null, signature: png(full[`${prefix}Signature`]),
      });
      const vacation = full.leaveType === 'vacation';
      const typeText = { sick: 'ขอลาป่วย', personal: 'ขอลากิจส่วนตัว', vacation: 'ขอลาพักผ่อน' }[full.leaveType];
      const buffer = await renderLeaveRequestPdf({
        kind: vacation ? 'vacation' : 'sick_personal',
        title: vacation ? 'แบบใบลาพักผ่อน' : 'แบบใบลาป่วย ลากิจส่วนตัว ลาคลอดบุตร',
        leaveType: full.leaveType,
        writtenAt: ORGANIZATION_NAME_TH,
        dateParts: { day: String(d), month: THAI_MONTHS[m - 1], year: String(y + 543) },
        subject: typeText,
        addressee: `ผู้อำนวยการ${ORGANIZATION_NAME_TH}`,
        name: fullName(employee), position: employee ? employee.position : null, department: employee ? employee.department : null,
        reason: full.reason, startLabel: thaiLong(full.startDate), endLabel: thaiLong(full.endDate), days: fmt(Number(full.days)),
        entitlementDays,
        last: earlier ? { from: thaiLong(earlier.startDate), to: thaiLong(earlier.endDate), days: fmt(Number(earlier.days)) } : { from: '', to: '', days: '' },
        contactAddress: full.contactAddress, contactPhone: full.contactPhone,
        requesterSignature: png(full.requesterSignature),
        fiscalYearBe: String(fy.be),
        statsRows: vacation
          ? [[fmt(vacationUsed), fmt(Number(full.days)), fmt(vacationUsed + Number(full.days))]]
          : [row('ป่วย', 'sick'), row('กิจส่วนตัว', 'personal'), ['คลอดบุตร', '', '', '']],
        checker: stageView('checker'), director: stageView('director'),
        footer: `${STATUS_LABEL[full.status]} · เอกสารจากระบบลงเวลาปฏิบัติงาน`,
      });
      return { filename: `leave-request-${full.startDate}.pdf`, contentType: 'application/pdf', buffer };
    },
  };
}

module.exports = { createLeaveRequestService, STATUS_LABEL, ELIGIBLE_EMPLOYEE_TYPE };

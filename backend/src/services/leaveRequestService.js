const { HttpError } = require('../utils/httpError');
const { canonicalRole, ROLES } = require('./authorizationService');
const { bangkokDate, createLeaveEntitlementService } = require('./leaveEntitlementService');
const { reevaluateDay } = require('./leaveReviewService');
const { reportHelpers } = require('./reportService');
const { parseSignature, parseAttachments } = require('../domain/leaveRequestFiles');
const { renderLeaveRequestPdf } = require('./export/leaveRequestPdf');
const { ORGANIZATION_NAME_TH, DIVISIONS } = require('../config/organization');
const { COMMITTEE_ROLES, FINAL_ROLE, FORMAT_LABEL, DECISION_LABEL, APPROVE_ACTION, roleByCode } = require('../domain/leaveCommittee');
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

const LEGACY_PENDING = ['pending_checker', 'pending_director']; // written by migration 038 before the committee existed
const STATUS_LABEL = {
  pending: 'รอพิจารณา', // refined to "รอ<บทบาท>" once the stage is known (see statusLabelOf)
  pending_checker: 'รอผู้ตรวจสอบ (ระบบเดิม)',
  pending_director: 'รอผู้อำนวยการ (ระบบเดิม)',
  approved: 'อนุมัติแล้ว',
  rejected: 'ไม่อนุมัติ',
  cancelled: 'ยกเลิกแล้ว',
};
const EMPTY_SIGN = { name: null, position: null, note: null, decision: null, decisionLabel: null, dateLabel: null, signature: null };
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
 * Leave requests for พนักงานส่วนงานจ้างเหมา, approved by the unit's "คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ" and printed on the
 * organisation's own forms.
 *
 *   submit (an employee of type `contract`, for themself, with contact details and a drawn signature)
 *     -> the committee of the requester's unit (กอง) is snapshotted into leave_request_stage; status `pending`, current stage = the
 *        first role that has a person
 *   stage 1 ผู้ตรวจสอบระดับงาน/สาขา/หลักสูตร -> 2 หัวหน้าผู้ตรวจสอบระดับหน่วยงาน -> 3 ผู้บังคับบัญชาระดับต้น -> 4 ผู้บังคับบัญชาระดับสูง
 *   approve moves to the next role that has a person; approve at the last role = approved (day rows materialised, attendance
 *   re-read); reject at any role = rejected. Every decision carries the signer's own drawn signature; name and position are
 *   captured at signing.
 *
 * Roles 1-3 may be empty for a unit (skipped); role 4 is required, so a unit without one cannot take requests (409
 * COMMITTEE_NOT_CONFIGURED) and nothing is silently auto-approved. The owner sets the committee per unit (ADMIN only).
 *
 * Who may decide: the person the snapshot names for the stage the request is waiting at, or an ADMIN (the owner, who can also
 * cover an absent assignee). Nobody ever decides their own request. Managers and executives have no approval power here unless
 * they sit on the committee.
 *
 * A decision is always against the stage the caller saw: a second click or a second reviewer gets 409 and changes nothing. Day
 * rows are written in the same transaction as the final approval, so a request can never be "approved" without the days that
 * make it count — and never counts before it is approved.
 */
function createLeaveRequestService({ repositories, dayReevaluator, now = () => new Date() }) {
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

  const isAdmin = (auth) => canonicalRole(auth.role) === ROLES.ADMIN;

  /** What the caller may do with one request, given its committee snapshot (resolved on the server, never by the SPA). */
  function powersOf(auth, request, stages) {
    const own = request.employeeUid === auth.employeeUid;
    const current = request.status === 'pending' ? stages.find((s) => s.stageNo === request.currentStage) || null : null;
    const canDecide = !own && Boolean(current) && (isAdmin(auth) || current.assigneeUid === auth.employeeUid);
    const canView = own || isAdmin(auth) || stages.some((s) => s.assigneeUid === auth.employeeUid);
    return { own, canDecide, canView, current };
  }

  const stagesByRequest = async (uids, withSignatures = false) => {
    const rows = uids.length ? await repositories.leaveRequests.listStages(uids, withSignatures) : [];
    const map = new Map(uids.map((uid) => [uid, []]));
    for (const row of rows) map.get(row.requestUid).push(row);
    return map;
  };

  function statusLabelOf(request, stages) {
    if (request.status !== 'pending') return STATUS_LABEL[request.status] || request.status;
    const role = roleByCode((stages.find((s) => s.stageNo === request.currentStage) || {}).roleCode);
    return role ? `รอ${role.labelTh}` : STATUS_LABEL.pending;
  }

  /** One committee row as the screens and the form show it: the person it was assigned to, and what they decided. */
  function stageView(s) {
    const role = roleByCode(s.roleCode);
    return {
      stage: s.stageNo, roleCode: s.roleCode, roleLabel: role.labelTh, kind: role.kind, format: FORMAT_LABEL,
      assignee: { name: s.assigneeName || null, position: s.assigneePosition || null },
      decision: s.decision || null, decisionLabel: s.decision ? DECISION_LABEL[role.kind][s.decision] : null,
      note: s.note || null, signer: s.decision ? { name: s.signerName || null, position: s.signerPosition || null } : null, at: s.decidedAt || null,
    };
  }

  async function present(requests, employees, auth) {
    const metas = requests.length ? await repositories.leaveRequests.listAttachmentMeta(requests.map((r) => r.requestUid)) : [];
    const stageMap = await stagesByRequest(requests.map((r) => r.requestUid));
    return requests.map((request) => {
      const employee = employees.get(request.employeeUid);
      const stages = stageMap.get(request.requestUid);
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
        statusLabel: statusLabelOf(request, stages),
        currentStage: request.status === 'pending' ? request.currentStage : null,
        createdAt: request.createdAt || null,
        attachments: metas.filter((m) => m.requestUid === request.requestUid).map(({ attachmentUid, fileName, contentType, sizeBytes }) => ({ attachmentUid, fileName, contentType, sizeBytes })),
        stages: stages.map(stageView),
        // Requests written before the committee existed (migration 038) keep their two decisions here.
        checker: request.checkerDecision ? { name: request.checkerName, position: request.checkerPosition, decision: request.checkerDecision, note: request.checkerNote || null, at: request.checkerAt || null } : null,
        director: request.directorDecision ? { name: request.directorName, position: request.directorPosition, decision: request.directorDecision, note: request.directorNote || null, at: request.directorAt || null } : null,
        mine: request.employeeUid === auth.employeeUid,
      };
    });
  }

  // ---- the committee ("ตอนที่ 4 คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ"), set per unit (กอง)

  const divisionOf = (code) => DIVISIONS.find((d) => d.code === code) || null;
  const activeEmployee = (e) => Boolean(e) && (!e.status || e.status === 'active');

  /** The one กอง an employee belongs to, or null when they belong to none or to several (then there is no committee to use). */
  async function unitOf(employeeUid) {
    const memberships = typeof repositories.authorization?.listMemberships === 'function' ? await repositories.authorization.listMemberships() : [];
    const codes = new Set(memberships.filter((m) => m.employeeUid === employeeUid && divisionOf(m.orgUnitCode)).map((m) => m.orgUnitCode));
    return codes.size === 1 ? [...codes][0] : null;
  }

  /**
   * The stages a request from `requesterUid` would run through today: roles of the unit that have an active person other than
   * the requester. `problem` is set when the final role has nobody, i.e. the request could never be approved.
   */
  async function committeeFor(unitCode, requesterUid) {
    const assigned = unitCode ? await repositories.leaveCommittee.listForUnit(unitCode) : [];
    const stages = [];
    for (const role of COMMITTEE_ROLES) {
      const row = assigned.find((r) => r.roleCode === role.code);
      if (!row || row.employeeUid === requesterUid) continue;
      const person = await repositories.employees.findByUid(row.employeeUid);
      if (!activeEmployee(person)) continue;
      stages.push({ stageNo: role.stage, roleCode: role.code, assigneeUid: person.employeeUid, assigneeName: fullName(person), assigneePosition: person.position || null });
    }
    const final = roleByCode(FINAL_ROLE);
    const problem = stages.some((s) => s.roleCode === FINAL_ROLE) ? null
      : !unitCode ? 'ยังไม่ทราบกองที่สังกัด จึงยังไม่มีคณะกรรมการพิจารณาใบลา'
        : `กองนี้ยังไม่ได้กำหนด${final.labelTh} จึงยังยื่นใบลาไม่ได้`;
    return { stages, problem };
  }

  function unitView(division, assigned, byUid) {
    const rows = assigned.filter((r) => r.orgUnitCode === division.code);
    return {
      code: division.code,
      nameTh: division.nameTh,
      ready: rows.some((r) => r.roleCode === FINAL_ROLE && byUid.has(r.employeeUid)),
      assignments: COMMITTEE_ROLES.map((role) => {
        const row = rows.find((r) => r.roleCode === role.code);
        const person = row ? byUid.get(row.employeeUid) : null;
        return { roleCode: role.code, stage: role.stage, roleLabel: role.labelTh, kind: role.kind, employeeUid: row ? row.employeeUid : null, name: person ? fullName(person) : null, position: person ? person.position || null : null };
      }),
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
      const committee = await committeeFor(await unitOf(auth.employeeUid), auth.employeeUid);
      if (committee.problem) throw new HttpError(409, 'COMMITTEE_NOT_CONFIGURED', committee.problem);
      await assertNoClash(auth.employeeUid, data, dates);
      const { attachments, ...fields } = data;
      const request = await repositories.leaveRequests.insert(
        { employeeUid: auth.employeeUid, ...fields, requestDate: today, days: data.dayPart === 'FULL' ? dates.length : 0.5, status: 'pending', currentStage: committee.stages[0].stageNo },
        { actorUid: auth.employeeUid, action: 'submit', stageNo: null, beforeStatus: null, afterStatus: 'pending', note: null },
        attachments,
        committee.stages,
      );
      return (await present([request], await employeeMap(), auth))[0];
    },

    async mine(auth) {
      const rows = await repositories.leaveRequests.listForEmployee(auth.employeeUid);
      return { rows: await present(rows, await employeeMap(), auth) };
    },

    /** Requests the caller may decide right now, with the stage (1-4) each one is waiting at. */
    async inbox(auth, query = {}) {
      const stage = query.stage === undefined || query.stage === '' ? null : Number(query.stage);
      if (stage !== null && !COMMITTEE_ROLES.some((r) => r.stage === stage)) throw bad('stage must be 1, 2, 3 or 4');
      const pending = await repositories.leaveRequests.listByStatus(['pending']);
      const stageMap = await stagesByRequest(pending.map((r) => r.requestUid));
      const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
      const mine = [];
      for (const request of pending) {
        if (!powersOf(auth, request, stageMap.get(request.requestUid)).canDecide) continue;
        counts[request.currentStage] += 1;
        if (stage === null || stage === request.currentStage) mine.push(request);
      }
      mine.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.requestUid.localeCompare(b.requestUid));
      const presented = await present(mine, await employeeMap(), auth);
      return { stage, counts, rows: presented.map((row, i) => ({ ...row, stage: mine[i].currentStage })) };
    },

    async decide(auth, requestUid, body = {}) {
      if (!body || typeof body !== 'object') throw bad('a JSON object is required');
      if (!ACTIONS.includes(body.action)) throw bad('action must be approve or reject');
      const note = cleanNote(body.note);
      const signature = parseSignature(body.signature, 'signature');
      const request = await repositories.leaveRequests.findByUid(requestUid);
      if (!request) throw new HttpError(404, 'NOT_FOUND', 'Leave request was not found');
      if (request.employeeUid === auth.employeeUid) throw new HttpError(403, 'FORBIDDEN', 'You cannot decide your own request');
      if (LEGACY_PENDING.includes(request.status)) {
        throw new HttpError(409, 'LEGACY_REQUEST', 'This request was filed before the approval committee existed; cancel it and file again');
      }
      if (request.status !== 'pending') throw new HttpError(409, 'REQUEST_NOT_PENDING', 'This request is no longer waiting for a decision');
      const stages = (await stagesByRequest([request.requestUid])).get(request.requestUid);
      const p = powersOf(auth, request, stages);
      if (!p.canDecide) throw new HttpError(403, 'FORBIDDEN', 'You cannot decide this request at its current stage');
      const role = roleByCode(p.current.roleCode);
      const approve = body.action === 'approve';
      const who = await signer(auth.employeeUid);
      const date = bangkokDate(now());
      const later = stages.filter((st) => st.stageNo > p.current.stageNo);
      const finalApproval = approve && later.length === 0;
      const patch = approve
        ? (finalApproval ? { status: 'approved', currentStage: null } : { status: 'pending', currentStage: later[0].stageNo })
        : { status: 'rejected', currentStage: null };
      const stageUpdate = {
        stageNo: p.current.stageNo, decision: approve ? 'approved' : 'rejected', note, signerUid: auth.employeeUid, signerName: who.name,
        signerPosition: who.position, decisionDate: date, signature,
      };
      const audit = { actorUid: auth.employeeUid, action: approve ? APPROVE_ACTION[role.kind] : 'reject', stageNo: p.current.stageNo, beforeStatus: 'pending', afterStatus: patch.status, note };
      let records = [];
      if (finalApproval) {
        const dates = await workingDates(request.startDate, request.endDate);
        if (dates.length === 0) throw new HttpError(409, 'NO_WORKING_DAY', 'The dates no longer contain a working day');
        records = dates.map((leaveDate) => ({
          employeeUid: request.employeeUid, leaveDate, leaveType: request.leaveType, dayPart: request.dayPart,
          dayFraction: request.dayPart === 'FULL' ? 1 : 0.5, reviewStatus: 'candidate', reviewReason: null, approvalStatus: 'approved',
          sourceSystem: SOURCE, sourcePeriod: leaveDate.slice(0, 7), sourceLine: 0, reviewedByUid: auth.employeeUid, reviewNote: note,
        }));
      }
      const outcome = await repositories.leaveRequests.applyTransition(
        request.requestUid, { status: 'pending', currentStage: p.current.stageNo }, patch, audit, records, stageUpdate,
      );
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
      if (request.status !== 'pending' && !LEGACY_PENDING.includes(request.status)) {
        throw new HttpError(409, 'REQUEST_NOT_PENDING', 'Only a request that is still waiting can be cancelled');
      }
      const outcome = await repositories.leaveRequests.applyTransition(
        request.requestUid, { status: request.status, currentStage: request.status === 'pending' ? request.currentStage : undefined }, { status: 'cancelled', currentStage: null },
        { actorUid: auth.employeeUid, action: 'cancel', stageNo: null, beforeStatus: request.status, afterStatus: 'cancelled', note: null },
      );
      if (outcome.conflict) throw new HttpError(409, 'REQUEST_NOT_PENDING', 'This request was decided before it could be cancelled');
      return (await present([await repositories.leaveRequests.findByUid(request.requestUid)], await employeeMap(), auth))[0];
    },

    /** The caller's own unit's committee, as the table on the request form shows it. */
    async myCommittee(auth) {
      const code = await unitOf(auth.employeeUid);
      const { stages, problem } = await committeeFor(code, auth.employeeUid);
      // Which seats the caller holds (anywhere), so the menu offers the inbox only to people who can act in it.
      const seats = (await repositories.leaveCommittee.list()).filter((r) => r.employeeUid === auth.employeeUid && divisionOf(r.orgUnitCode))
        .map((r) => ({ unitCode: r.orgUnitCode, unitNameTh: divisionOf(r.orgUnitCode).nameTh, roleCode: r.roleCode, roleLabel: roleByCode(r.roleCode).labelTh }));
      return {
        admin: isAdmin(auth),
        seats,
        unit: code ? { code, nameTh: divisionOf(code).nameTh } : null,
        ready: problem === null,
        problem,
        rows: stages.map((s) => ({
          stage: s.stageNo, roleCode: s.roleCode, roleLabel: roleByCode(s.roleCode).labelTh, kind: roleByCode(s.roleCode).kind,
          name: s.assigneeName, position: s.assigneePosition, format: FORMAT_LABEL,
        })),
      };
    },

    /** Owner screen: every unit with its four roles, and the people who can be picked. ADMIN only. */
    async committees(auth) {
      if (!isAdmin(auth)) throw new HttpError(403, 'FORBIDDEN', 'Only an administrator manages the approval committee');
      const everyone = await repositories.employees.list();
      const people = everyone.filter(activeEmployee);
      const byUid = new Map(people.map((e) => [e.employeeUid, e]));
      const assigned = await repositories.leaveCommittee.list();
      const memberships = typeof repositories.authorization?.listMemberships === 'function' ? await repositories.authorization.listMemberships() : [];
      const unitOfPerson = new Map(memberships.filter((m) => divisionOf(m.orgUnitCode)).map((m) => [m.employeeUid, m.orgUnitCode]));
      const personView = (e) => ({
        employeeUid: e.employeeUid, employeeId: e.employeeId, name: fullName(e), position: e.position || null, unitCode: unitOfPerson.get(e.employeeUid) || null,
        titleTh: e.titleTh || null, firstNameTh: e.firstNameTh, lastNameTh: e.lastNameTh, email: e.email, department: e.department, role: e.role,
        attendanceExempt: Boolean(e.attendanceExempt), endDate: e.endDate || null,
      });
      const byCode = (a, b) => String(a.employeeId).localeCompare(String(b.employeeId), 'en', { numeric: true });
      return {
        roles: COMMITTEE_ROLES.map((r) => ({ code: r.code, stage: r.stage, kind: r.kind, labelTh: r.labelTh, required: r.code === FINAL_ROLE })),
        units: DIVISIONS.map((d) => unitView(d, assigned, byUid)),
        candidates: people.map(personView).sort(byCode),
        // People who left: only the people form shows them, so a wrong end date can be corrected.
        former: everyone.filter((e) => e.status === 'resigned' && e.endDate).map(personView).sort(byCode),
      };
    },

    /** Set some roles of one unit's committee (omitted roles stay; null clears a role). ADMIN only, audited. */
    async saveCommittee(auth, unitCode, body = {}) {
      if (!isAdmin(auth)) throw new HttpError(403, 'FORBIDDEN', 'Only an administrator manages the approval committee');
      if (!divisionOf(unitCode)) throw bad('unit is not a known กอง');
      const input = body && typeof body === 'object' ? body.assignments : null;
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('assignments must be an object of role -> employeeUid or null');
      const wanted = {};
      for (const [roleCode, uid] of Object.entries(input)) {
        if (!roleByCode(roleCode)) throw bad(`unknown role: ${roleCode}`);
        if (uid !== null && typeof uid !== 'string') throw bad(`${roleCode} must be an employeeUid or null`);
        if (uid) {
          const person = await repositories.employees.findByUid(uid);
          if (!activeEmployee(person)) throw bad(`${roleCode}: employee was not found or is not active`);
        }
        wanted[roleCode] = uid || null;
      }
      // The committee as it will be: nobody may hold two roles in one unit (one person would sign the same request twice).
      const final = new Map((await repositories.leaveCommittee.listForUnit(unitCode)).map((r) => [r.roleCode, r.employeeUid]));
      for (const [roleCode, uid] of Object.entries(wanted)) { if (uid) final.set(roleCode, uid); else final.delete(roleCode); }
      const holders = [...final.values()];
      if (new Set(holders).size !== holders.length) throw bad('a person can hold only one committee role in a unit');
      try {
        await repositories.leaveCommittee.replaceUnit(unitCode, wanted, auth.employeeUid);
      } catch (error) {
        if (error && error.code === 'COMMITTEE_DUPLICATE') throw bad(error.message);
        throw error;
      }
      const people = (await repositories.employees.list()).filter(activeEmployee);
      return unitView(divisionOf(unitCode), await repositories.leaveCommittee.list(), new Map(people.map((e) => [e.employeeUid, e])));
    },

    /** One attachment's bytes — for the requester and for anyone who can act on the request. */
    async attachment(auth, requestUid, attachmentUid) {
      const request = await repositories.leaveRequests.findByUid(requestUid);
      if (!request) throw new HttpError(404, 'NOT_FOUND', 'Leave request was not found');
      if (!powersOf(auth, request, (await stagesByRequest([request.requestUid])).get(request.requestUid)).canView) {
        throw new HttpError(403, 'FORBIDDEN', 'This request is outside your scope');
      }
      const file = await repositories.leaveRequests.getAttachment(requestUid, attachmentUid);
      if (!file) throw new HttpError(404, 'NOT_FOUND', 'Attachment was not found');
      return { fileName: file.fileName, contentType: file.contentType, content: Buffer.from(file.content) };
    },

    /** The printed form (PDF) for one request, with whatever signatures exist so far. */
    async form(auth, requestUid) {
      const full = await repositories.leaveRequests.findForm(requestUid);
      if (!full) throw new HttpError(404, 'NOT_FOUND', 'Leave request was not found');
      const stages = (await stagesByRequest([full.requestUid], true)).get(full.requestUid);
      if (!powersOf(auth, full, stages).canView) throw new HttpError(403, 'FORBIDDEN', 'This request is outside your scope');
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
      // The printed form has three signing places. Committee requests fill them from the roles (ผู้ตรวจสอบ = the last checking role that
      // signed, ความเห็นของผู้บังคับบัญชา = ผู้บังคับบัญชาระดับต้น, คำสั่ง = ผู้บังคับบัญชาระดับสูง); the full committee prints on page 2.
      const signed = (s) => {
        if (!s || !s.decision) return EMPTY_SIGN;
        const kind = roleByCode(s.roleCode).kind;
        return {
          name: s.signerName || null, position: s.signerPosition || null, note: s.note || null, decision: s.decision,
          decisionLabel: DECISION_LABEL[kind][s.decision], dateLabel: s.decisionDate ? thaiLong(s.decisionDate) : null, signature: png(s.signature),
        };
      };
      const legacy = (prefix) => ({
        name: full[`${prefix}Name`] || null, position: full[`${prefix}Position`] || null, note: full[`${prefix}Note`] || null,
        decision: full[`${prefix}Decision`] || null, decisionLabel: null, dateLabel: full[`${prefix}Date`] ? thaiLong(full[`${prefix}Date`]) : null,
        signature: png(full[`${prefix}Signature`]),
      });
      const byRole = (code) => stages.find((st) => st.roleCode === code);
      const checkers = stages.filter((st) => roleByCode(st.roleCode).kind === 'check' && st.decision);
      let signing;
      if (stages.length) {
        signing = { checker: signed(checkers[checkers.length - 1]), opinion: signed(byRole('first_supervisor')), director: signed(byRole(FINAL_ROLE)) };
      } else {
        signing = { checker: legacy('checker'), opinion: legacy('checker'), director: legacy('director') };
      }
      const committee = stages.map((st) => ({
        roleLabel: roleByCode(st.roleCode).labelTh, name: st.assigneeName || '', position: st.assigneePosition || '', format: FORMAT_LABEL,
        result: signed(st).decisionLabel || (full.status === 'pending' && full.currentStage === st.stageNo ? 'รอพิจารณา' : ''),
        signedBy: st.decision ? st.signerName || '' : '', dateLabel: signed(st).dateLabel || '', signature: signed(st).signature,
      }));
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
        ...signing,
        committee: committee.length ? committee : null,
        footer: `${statusLabelOf(full, stages)} · เอกสารจากระบบลงเวลาปฏิบัติงาน`,
      });
      return { filename: `leave-request-${full.startDate}.pdf`, contentType: 'application/pdf', buffer };
    },
  };
}

module.exports = { createLeaveRequestService, STATUS_LABEL, ELIGIBLE_EMPLOYEE_TYPE };

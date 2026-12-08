/**
 * In-repo attendance rule engine — ISOLATED groundwork for D-10.
 *
 * WHY THIS FILE EXISTS, AND WHAT IT IS NOT
 * ---------------------------------------
 * The owner approved the in-repo rule-engine direction for D-10, but the current calculation path must not
 * change until the engine is proven. This module is therefore **pure and unwired**: no service imports it, no
 * route calls it, and nothing in `attendanceComputeService`/`attendanceCoreClient` was touched. Landing it
 * changes zero behaviour; it gives the seven blocked slices one place to converge on.
 *
 * RULES — where they come from, exactly
 * -------------------------------------
 * `AR-0001`, approved 2026-10-16 (docs/memory/DECISIONS.md, D-E): work 08:30–16:30, **late after 08:30**,
 * **early before 16:30**, Monday–Friday, 2026 calendar year. `AR-0002` (2027) is NOT approved, so this module
 * refuses a date outside the approved year rather than assuming the next year looks the same.
 *
 * There is deliberately **no ABSENT status**: the approved rules describe what a scan means, not what a
 * missing scan means. Absence is a HR decision with its own evidence, so the engine reports `no_data` and lets
 * a human decide — the "ไม่มี ABSENT" rule.
 *
 * `AR-0001-R1` (owner decisions, 2026-12): the HIP "Daytime" schedule in use — work 08:30–16:30, late grace 0,
 * early grace 0, check-in window 05:00–12:00, check-out window 14:00–23:30 (inclusive; an assumption to verify
 * against HIP). Which scan is the check-in / check-out lives in `scanClassification.js`. On top of AR-0001:
 *   - the check-out and early leave are judged only once the day has closed (midnight);
 *   - approved MORNING leave: the check-in is the earliest scan before 14:00 and lateness is measured against
 *     13:00 (on time up to 13:00, late after), and a missing check-in is not reported;
 *   - approved AFTERNOON leave: no missing check-out and no early leave;
 *   - leave that is not approved exempts nothing;
 *   - a missing check-in is reported apart from lateness and is never added to the late count;
 *   - a workday whose scans all fall outside both windows is `admin_review` (never `no_data`); a day with no
 *     scan at all stays `no_data`.
 *
 * Times are `HH:MM` strings in Asia/Bangkok wall-clock and are compared as minutes-of-day. No Date objects, no
 * timezone arithmetic, no database: that is what makes this testable without a container.
 */

const RULE_VERSION = 'AR-0001-R1';
const POLICY_YEAR = 2026;

const POLICY = Object.freeze({
  version: RULE_VERSION,
  year: POLICY_YEAR,
  workStart: '08:30',
  workEnd: '16:30',
  // Approved morning leave: the working day starts after lunch, so lateness is measured from here.
  morningLeaveWorkStart: '13:00',
  // ISO weekday numbers that are worked. 1 = Monday ... 7 = Sunday.
  workdays: Object.freeze([1, 2, 3, 4, 5]),
});

const STATUS = Object.freeze({
  PRESENT: 'present',
  LATE: 'late',
  EARLY_LEAVE: 'early_leave',
  LATE_AND_EARLY_LEAVE: 'late_and_early_leave',
  LEAVE: 'leave',
  HOLIDAY: 'holiday',
  NO_DATA: 'no_data',
  // Scans exist but every one is outside both windows: a person decides, the engine does not guess.
  ADMIN_REVIEW: 'admin_review',
});

function minutesOfDay(hhmm) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm ?? ''));
  if (!match) {
    const error = new Error('RULE_INPUT_INVALID: a time must be HH:MM (24h)');
    error.code = 'RULE_INPUT_INVALID';
    throw error;
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * True only for a `YYYY-MM-DD` that exists on the calendar. `Date.parse` is not enough: V8 accepts
 * day 29-31 for any month and silently rolls it into the next month.
 */
function isCalendarDate(dateOnly) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateOnly ?? ''));
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day;
}

/** ISO weekday from a `YYYY-MM-DD` string, without constructing a local Date. */
function isoWeekday(dateOnly) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateOnly ?? ''));
  if (!match) {
    const error = new Error('RULE_INPUT_INVALID: a date must be YYYY-MM-DD');
    error.code = 'RULE_INPUT_INVALID';
    throw error;
  }
  const [, year, month, day] = match.map(Number);
  if (!isCalendarDate(dateOnly)) {
    // Date.UTC rolls 2026-02-31 over to 2026-03-03; evaluating that day instead would be invented.
    const error = new Error('RULE_INPUT_INVALID: the date is not on the calendar');
    error.code = 'RULE_INPUT_INVALID';
    throw error;
  }
  const utc = Date.UTC(year, month - 1, day);
  const weekday = new Date(utc).getUTCDay(); // 0 = Sunday
  return weekday === 0 ? 7 : weekday;
}

function assertPolicyYear(dateOnly) {
  const year = Number(String(dateOnly).slice(0, 4));
  if (year !== POLICY.year) {
    const error = new Error(
      `RULE_YEAR_NOT_APPROVED: ${year} has no approved rule set (only ${POLICY.year} / ${RULE_VERSION} is approved)`,
    );
    error.code = 'RULE_YEAR_NOT_APPROVED';
    throw error;
  }
}

/**
 * Which punches are missing on a day, for reporting. Separate from lateness on purpose: a missing
 * check-in is NOT a late arrival and is never added to the late count.
 *
 * Only a closed workday that has at least one scan can be missing a punch. A day with no scan at all
 * stays `no_data` (an open question for the owner), and an open day cannot be judged yet.
 * Approved leave explains an absent punch: morning leave the check-in, afternoon leave the check-out,
 * full-day leave both. Leave that is not approved gives no exemption — the caller passes approved parts only.
 *
 * @param {{checkIn?: string|null, checkOut?: string|null, isWorkday?: boolean, dayClosed?: boolean,
 *          approvedLeaveParts?: Iterable<string>}} input
 * @returns {{missingCheckIn: boolean, missingCheckOut: boolean}}
 */
function missingPunches(input) {
  const { checkIn = null, checkOut = null, isWorkday = true, dayClosed = false, approvedLeaveParts = [] } = input || {};
  const parts = new Set(approvedLeaveParts);
  const hasScan = checkIn != null || checkOut != null;
  if (!isWorkday || !dayClosed || !hasScan || parts.has('FULL')) {
    return { missingCheckIn: false, missingCheckOut: false };
  }
  return {
    missingCheckIn: checkIn == null && !parts.has('AM'),
    missingCheckOut: checkOut == null && !parts.has('PM'),
  };
}

/** Today in Asia/Bangkok as `YYYY-MM-DD`. A day closes at midnight: it is closed once it is before today. */
function bangkokToday(now = new Date()) {
  return new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10);
}

/**
 * Evaluates one employee-day.
 *
 * `today` (Bangkok date) decides whether the day is closed. A check-out and early leave are judged only
 * on a closed day; a check-in and lateness are judged as soon as the check-in exists.
 * `approvedLeaveParts` holds the APPROVED half-day parts for this person-day ('AM', 'PM'); morning leave
 * means a late arrival is not counted, afternoon leave means leaving before the end of work is not.
 *
 * `unassignedScans` are the day's scans the window rule assigned to neither check-in nor check-out.
 *
 * @param {{date: string, checkIn?: string|null, checkOut?: string|null, leave?: boolean,
 *          approvedLeaveParts?: Iterable<string>, unassignedScans?: string[]}} input
 * @param {{policy?: typeof POLICY, holiday?: boolean, today?: string}} options
 * @returns {{status: string, isWorkday: boolean, dayClosed: boolean, lateMinutes: number,
 *            earlyLeaveMinutes: number, ruleVersion: string, reasons: string[]}}
 */
function evaluateDay(input, options = {}) {
  const policy = options.policy || POLICY;
  const { date, checkIn = null, checkOut = null, leave = false, approvedLeaveParts = [], unassignedScans = [] } = input || {};
  assertPolicyYear(date);

  const today = options.today || bangkokToday();
  const dayClosed = date < today;
  const parts = new Set(approvedLeaveParts);
  const weekday = isoWeekday(date);
  const isWorkday = policy.workdays.includes(weekday) && options.holiday !== true;
  const reasons = [];
  const result = {
    status: STATUS.NO_DATA,
    isWorkday,
    dayClosed,
    lateMinutes: 0,
    earlyLeaveMinutes: 0,
    ruleVersion: policy.version,
    reasons,
  };

  if (!isWorkday) {
    result.status = STATUS.HOLIDAY;
    reasons.push('non_workday');
    return result;
  }
  if (leave) {
    result.status = STATUS.LEAVE;
    reasons.push('approved_leave');
    return result;
  }
  if (checkIn == null && checkOut == null) {
    if (unassignedScans.length > 0) {
      // There are scans, none usable: not "no data" — somebody has to look at them.
      result.status = STATUS.ADMIN_REVIEW;
      reasons.push('scans_outside_windows', 'admin_review');
      return result;
    }
    // Not ABSENT: the approved rules say nothing about a missing scan. A human decides.
    reasons.push('no_scan');
    return result;
  }
  if (unassignedScans.length > 0) reasons.push('unassigned_scans');

  // Approved morning leave: the day starts after lunch, so lateness counts from 13:00 instead of 08:30.
  const start = minutesOfDay(parts.has('AM') ? policy.morningLeaveWorkStart : policy.workStart);
  const end = minutesOfDay(policy.workEnd);
  if (checkIn != null) {
    const late = minutesOfDay(checkIn) - start;
    if (late > 0) {
      result.lateMinutes = late;
      reasons.push('late_after_work_start');
    }
  }
  if (!dayClosed) {
    reasons.push('day_open');
  } else if (checkOut != null && !parts.has('PM')) {
    const early = end - minutesOfDay(checkOut);
    if (early > 0) {
      result.earlyLeaveMinutes = early;
      reasons.push('early_before_work_end');
    }
  }
  const missing = missingPunches({ checkIn, checkOut, isWorkday, dayClosed, approvedLeaveParts: parts });
  if (missing.missingCheckIn) reasons.push('missing_check_in');
  if (missing.missingCheckOut) reasons.push('missing_check_out');

  if (result.lateMinutes > 0 && result.earlyLeaveMinutes > 0) result.status = STATUS.LATE_AND_EARLY_LEAVE;
  else if (result.lateMinutes > 0) result.status = STATUS.LATE;
  else if (result.earlyLeaveMinutes > 0) result.status = STATUS.EARLY_LEAVE;
  else {
    result.status = STATUS.PRESENT;
    reasons.push('within_window');
  }
  return result;
}

module.exports = {
  missingPunches,
  bangkokToday,
  RULE_VERSION,
  POLICY,
  STATUS,
  minutesOfDay,
  isCalendarDate,
  isoWeekday,
  evaluateDay,
};

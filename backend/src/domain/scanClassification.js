/**
 * Which scan of the day is the check-in and which is the check-out (rule AR-0001-R1).
 *
 * Pure: no database, no clock, no timezone. Times are `HH:MM` Asia/Bangkok wall clock strings.
 *
 * The rule is the HIP "Daytime" schedule that is actually in use (owner evidence, 2026-12):
 *   work 08:30–16:30, late grace 0, early grace 0, check-in window 05:00–12:00, check-out window 14:00–23:30.
 *   - check-in  = the EARLIEST scan inside the check-in window;
 *   - check-out = the LATEST scan inside the check-out window;
 *   - every other scan stays raw, is assigned to neither, and is returned as `unassigned` for admin review.
 *
 * ASSUMPTION TO VERIFY AGAINST HIP: both windows are INCLUSIVE at both ends (a scan at exactly 05:00 or 12:00
 * is a check-in, at exactly 14:00 or 23:30 a check-out). No scan in the January–November 2569 data sits on
 * any of those four minutes, so the assumption changes no stored result today. HIP report times carry only
 * HH:MM, so 12:00:30 cannot be told from 12:00.
 *
 * Approved MORNING leave moves the person's arrival into the afternoon, so for that day the check-in is the
 * earliest scan before 14:00 (still not before 05:00). The engine then measures lateness against 13:00.
 *
 * The scan type a source may carry (`in` / `out`) is deliberately NOT used: the windows decide.
 * Whether the check-out may be judged (early leave, missing punch) depends on the day being closed; that is
 * the rule engine's decision, not this module's.
 */

const WINDOWS = Object.freeze({
  checkIn: Object.freeze({ from: '05:00', to: '12:00' }),
  checkOut: Object.freeze({ from: '14:00', to: '23:30' }),
});
/** With approved morning leave the check-in window runs up to (not including) the check-out window. */
const MORNING_LEAVE_CHECK_IN_UNTIL = '14:00';

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

function toMinutes(hhmm) {
  const match = TIME.exec(String(hhmm ?? ''));
  if (!match) {
    const error = new Error('RULE_INPUT_INVALID: a scan time must be HH:MM (24h)');
    error.code = 'RULE_INPUT_INVALID';
    throw error;
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * @param {Array<{time: string}|string>} scans
 * @param {{morningLeave?: boolean}} options `morningLeave`: the person has APPROVED morning leave that day
 * @returns {{checkIn: string|null, checkOut: string|null, scanCount: number, unassigned: string[],
 *            basis: 'none'|'windows'|'windows_morning_leave'}}
 */
function classifyScans(scans, options = {}) {
  const times = (Array.isArray(scans) ? scans : [])
    .map((scan) => (typeof scan === 'string' ? scan : scan.time))
    .map((time) => ({ time, minutes: toMinutes(time) }))
    .sort((a, b) => a.minutes - b.minutes);
  if (times.length === 0) return { checkIn: null, checkOut: null, scanCount: 0, unassigned: [], basis: 'none' };

  const morningLeave = options.morningLeave === true;
  const inFrom = toMinutes(WINDOWS.checkIn.from);
  const inTo = morningLeave ? toMinutes(MORNING_LEAVE_CHECK_IN_UNTIL) - 1 : toMinutes(WINDOWS.checkIn.to);
  const outFrom = toMinutes(WINDOWS.checkOut.from);
  const outTo = toMinutes(WINDOWS.checkOut.to);

  const inside = (scan, from, to) => scan.minutes >= from && scan.minutes <= to;
  const ins = times.filter((scan) => inside(scan, inFrom, inTo));
  const outs = times.filter((scan) => inside(scan, outFrom, outTo));
  const checkIn = ins.length > 0 ? ins[0] : null;
  const checkOut = outs.length > 0 ? outs[outs.length - 1] : null;

  // A second scan in the very same minute as an assigned one is the same scan twice, not a scan to review.
  const assigned = new Set([checkIn?.time, checkOut?.time].filter(Boolean));
  const unassigned = times.filter((scan) => scan !== checkIn && scan !== checkOut && !assigned.has(scan.time)).map((scan) => scan.time);
  return {
    checkIn: checkIn ? checkIn.time : null,
    checkOut: checkOut ? checkOut.time : null,
    scanCount: times.length,
    unassigned,
    basis: morningLeave ? 'windows_morning_leave' : 'windows',
  };
}

module.exports = { classifyScans, WINDOWS, MORNING_LEAVE_CHECK_IN_UNTIL };

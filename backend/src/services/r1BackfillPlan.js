const engine = require('../domain/attendanceRuleEngine');
const { classifyScans } = require('../domain/scanClassification');

/**
 * Read-only plan for moving stored 2569 days from the old rule (AR-0001) to AR-0001-R1.
 *
 * Pure: it is given the stored rows, the raw scans and the approved leave parts, and returns TOTALS only
 * (no employee, no date list). It never writes. A row is planned only when
 *   - it was derived from scans (source FACESCAN) — a manual correction is never planned, never changed;
 *   - it is not already R1;
 *   - raw scans exist for it (otherwise it cannot be re-read and is reported as such).
 * The re-evaluation is the same classifyScans + evaluateDay that the import and a leave decision use.
 *
 * @param {{rows: Array, scansByDay: Map<string,string[]>, leavePartsByDay: Map<string,string[]>,
 *          holidays: Set<string>, today: string}} input
 *   rows: {employeeUid, date 'YYYY-MM-DD', checkIn 'HH:MM'|null, checkOut 'HH:MM'|null, lateMinutes, earlyMinutes,
 *          status, sourceSystem, ruleVersionCode}; keys of the maps are `${employeeUid}|${date}`.
 */
function planR1Backfill({ rows, scansByDay, leavePartsByDay = new Map(), holidays = new Set(), today }) {
  const blank = () => ({
    rows: 0, alreadyR1: 0, manualSkipped: 0, noRawScans: 0, planned: 0, unchanged: 0,
    changes: { checkIn: 0, checkOut: 0, lateMinutes: 0, earlyMinutes: 0, status: 0, toAdminReview: 0 },
    lateDaysBefore: 0, lateDaysAfter: 0, missingCheckInAfter: 0, missingCheckOutAfter: 0, strayScanDays: 0,
  });
  const total = blank();
  const byMonth = new Map();
  const month = (key) => { if (!byMonth.has(key)) byMonth.set(key, blank()); return byMonth.get(key); };

  for (const row of rows) {
    const bucketList = [total, month(row.date.slice(0, 7))];
    const bump = (fn) => bucketList.forEach(fn);
    bump((b) => { b.rows += 1; });
    if (row.sourceSystem !== 'FACESCAN') { bump((b) => { b.manualSkipped += 1; }); continue; }
    if (row.ruleVersionCode === engine.RULE_VERSION) { bump((b) => { b.alreadyR1 += 1; }); continue; }
    const key = `${row.employeeUid}|${row.date}`;
    const times = scansByDay.get(key);
    if (!times || times.length === 0) { bump((b) => { b.noRawScans += 1; }); continue; }

    const parts = leavePartsByDay.get(key) || [];
    const scans = classifyScans(times, { morningLeave: parts.includes('AM') });
    const result = engine.evaluateDay({
      date: row.date, checkIn: scans.checkIn, checkOut: scans.checkOut, approvedLeaveParts: parts, unassignedScans: scans.unassigned,
    }, { holiday: holidays.has(row.date), today });
    const afterStatus = result.status === engine.STATUS.ADMIN_REVIEW ? 'pending'
      : result.status === engine.STATUS.LATE || result.status === engine.STATUS.LATE_AND_EARLY_LEAVE ? 'late'
        : result.status === engine.STATUS.HOLIDAY ? 'holiday' : result.status === engine.STATUS.LEAVE ? 'leave'
          : result.status === engine.STATUS.NO_DATA ? 'pending' : 'present';

    const diff = {
      checkIn: (row.checkIn || null) !== scans.checkIn,
      checkOut: (row.checkOut || null) !== scans.checkOut,
      lateMinutes: Number(row.lateMinutes || 0) !== result.lateMinutes,
      earlyMinutes: Number(row.earlyMinutes || 0) !== result.earlyLeaveMinutes,
      status: row.status !== afterStatus,
      toAdminReview: result.status === engine.STATUS.ADMIN_REVIEW,
    };
    const changed = Object.values(diff).some(Boolean);
    const missing = engine.missingPunches({
      checkIn: scans.checkIn, checkOut: scans.checkOut, isWorkday: result.isWorkday, dayClosed: result.dayClosed, approvedLeaveParts: parts,
    });
    bump((b) => {
      b.planned += 1;
      if (changed) { for (const [field, on] of Object.entries(diff)) if (on) b.changes[field] += 1; } else b.unchanged += 1;
      if (row.status === 'late') b.lateDaysBefore += 1;
      if (result.lateMinutes > 0) b.lateDaysAfter += 1;
      if (missing.missingCheckIn) b.missingCheckInAfter += 1;
      if (missing.missingCheckOut) b.missingCheckOutAfter += 1;
      if (scans.unassigned.length > 0) b.strayScanDays += 1;
    });
  }
  return { total, byMonth: Object.fromEntries([...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b))) };
}

module.exports = { planR1Backfill };

const { missingPunches, bangkokToday } = require('../domain/attendanceRuleEngine');

/**
 * The punch flags a person-day shows next to "late" (rule AR-0001-R1), computed when the day is READ, so a
 * leave decision that comes later is reflected without rewriting the stored row.
 *
 *   missingCheckIn / missingCheckOut  a closed workday with a scan that lacks the punch and no APPROVED leave
 *                                     (morning leave explains the check-in, afternoon leave the check-out);
 *   adminReview                       scans exist but every one is outside both HIP windows.
 *
 * A missing check-in is never part of `isLate`. A day with no scan at all carries no flag (it has no row).
 */
async function approvedPartsByDay(repositories, start, end) {
  const parts = new Map();
  if (typeof repositories.leaveRecords?.listBetween !== 'function') return parts;
  for (const record of await repositories.leaveRecords.listBetween(start, end)) {
    if (record.approvalStatus !== 'approved' || record.reviewStatus === 'needs_review') continue;
    if (!['AM', 'PM', 'FULL'].includes(record.dayPart)) continue;
    const key = `${record.employeeUid}|${String(record.leaveDate).slice(0, 10)}`;
    if (!parts.has(key)) parts.set(key, new Set());
    parts.get(key).add(record.dayPart);
  }
  return parts;
}

async function withPunchFlags(repositories, rows, date, now = new Date()) {
  if (rows.length === 0) return rows;
  const parts = await approvedPartsByDay(repositories, date, date);
  const today = bangkokToday(now);
  return rows.map((row) => {
    const isWorkday = row.dayClassification !== 'holiday' && row.dayClassification !== 'weekend';
    const { missingCheckIn, missingCheckOut } = missingPunches({
      checkIn: row.checkIn,
      checkOut: row.checkOut,
      isWorkday,
      dayClosed: String(row.date).slice(0, 10) < today,
      approvedLeaveParts: parts.get(`${row.employeeUid}|${String(row.date).slice(0, 10)}`) || [],
    });
    return { ...row, missingCheckIn, missingCheckOut, adminReview: row.computationStatus === 'insufficient_data' };
  });
}

module.exports = { withPunchFlags, approvedPartsByDay };

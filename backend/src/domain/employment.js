/**
 * Does this person belong in a report whose period starts on `periodStart` (YYYY-MM-DD)?
 * Someone who left (endDate, migration 042) stays in every period up to their last day, so past reports keep their totals.
 */
function employedSince(employee, periodStart) {
  if (employee.endDate && employee.status !== 'inactive') return employee.endDate >= periodStart;
  return employee.status === undefined || employee.status === 'active';
}

module.exports = { employedSince };

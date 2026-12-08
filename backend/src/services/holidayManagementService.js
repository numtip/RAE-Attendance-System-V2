const { HttpError } = require('../utils/httpError');
const { resolveScope } = require('./authorizationService');
const { backupBeforeWrite } = require('./productionBackup');
const engine = require('../domain/attendanceRuleEngine');
const { deriveSummary } = require('./attendanceRecordService');
const { createAttendanceMariaDbRepository } = require('../repositories/mariadb/attendanceMariaDbRepository');
const { createAttendanceHolidayMariaDbRepository } = require('../repositories/mariadb/attendanceHolidayMariaDbRepository');
const { getPool } = require('../db/pool');

function createHolidayManagementService(container, backup = backupBeforeWrite) {
  const { repositories } = container;
  async function owner(auth) {
    if (!(await resolveScope(auth, repositories, 'data')).all) throw new HttpError(403, 'FORBIDDEN', 'Owner access required');
  }
  async function recalculate(connection, dates) {
    const holidayRepo = createAttendanceHolidayMariaDbRepository(connection);
    const attendance = createAttendanceMariaDbRepository(connection);
    let protectedSummaries = 0;
    let legacyRows = 0;
    const protectedPeriods = new Set();
    const periods = new Set(dates.map((date) => date.slice(0, 7)));
    for (const period of periods) {
      const [year, month] = period.split('-').map(Number);
      const [summaries] = await connection.query(`SELECT employee_uid, calculated_at, source_kind,
        total_work_days, total_present, total_late, total_leave, total_late_minutes,
        total_early_minutes, total_work_hours, pending_days, holiday_days
        FROM monthly_summary WHERE year=? AND month=? FOR UPDATE`, [year, month]);
      for (const row of summaries) {
        const rows = (await attendance.findForEmployee(row.employee_uid)).filter((item) => item.date.startsWith(period));
        const before = deriveSummary(row.employee_uid, year, month, rows);
        const fields = [
          ['total_work_days', 'totalWorkDays'], ['total_present', 'totalPresent'], ['total_late', 'totalLate'],
          ['total_leave', 'totalLeave'], ['total_late_minutes', 'totalLateMinutes'],
          ['total_work_hours', 'totalWorkHours'],
          ['pending_days', 'pendingDays'], ['holiday_days', 'holidayDays'],
        ];
        // The previous MariaDB reader omitted early_minutes, so its own derived summaries
        // stored zero even when daily records contained early departures. Correct only that
        // identifiable zero; a different nonzero discrepancy is still protected.
        const earlyMismatch = Number(row.total_early_minutes) !== 0
          && Number(row.total_early_minutes) !== Number(before.totalEarlyMinutes);
        if (!row.calculated_at || row.source_kind !== 'derived_from_daily_attendance' || earlyMismatch
          || fields.some(([stored, derived]) => Math.abs(Number(row[stored]) - Number(before[derived])) > 0.01)) {
          protectedPeriods.add(`${row.employee_uid}|${period}`);
        }
      }
    }
    for (const date of new Set(dates)) {
      const holiday = (await holidayRepo.listApproved(date, date)).length > 0;
      const [rows] = await connection.query(`SELECT employee_uid, is_leave, computation_status, rule_version_code,
        DATE_FORMAT(DATE_ADD(check_in, INTERVAL 7 HOUR), '%H:%i') AS check_in,
        DATE_FORMAT(DATE_ADD(check_out, INTERVAL 7 HOUR), '%H:%i') AS check_out
        FROM daily_attendance WHERE date = ? FOR UPDATE`, [date]);
      // Same exemption source as the daily write path: approved, non-review leave parts only.
      const [leaveRows] = await connection.query(`SELECT employee_uid, day_part FROM employee_leave_record
        WHERE leave_date = ? AND approval_status = 'approved' AND review_status <> 'needs_review'`, [date]);
      const leavePartsOf = (uid) => leaveRows.filter((item) => item.employee_uid === uid).map((item) => item.day_part);
      for (const row of rows) {
        // A day held for admin review has scans the stored times do not show; re-evaluating it from the
        // (empty) times would silently turn it into "no data". Leave it for the admin.
        if (row.computation_status === 'insufficient_data') continue;
        // A row stored under an earlier rule version had its check-in / check-out chosen by that rule (a lone
        // afternoon scan was stored as an arrival). Evaluating it as R1 would stamp the row R1 while keeping the old
        // rule's choice, and R1's leave exemptions and day-close logic would apply to times R1 never chose. So such a
        // row is recalculated exactly as before (stored times, thresholds only: day closed, no leave exemption) and
        // KEEPS its own rule version. Only the backfill, which re-reads the raw scans, moves a row to R1.
        const legacy = Boolean(row.rule_version_code) && row.rule_version_code !== engine.RULE_VERSION;
        if (legacy) legacyRows += 1;
        const dayInput = { date, checkIn: row.check_in, checkOut: row.check_out, leave: Boolean(row.is_leave) };
        let evaluation;
        try {
          evaluation = legacy
            ? engine.evaluateDay(dayInput, { holiday, today: '9999-12-31' })
            : engine.evaluateDay({ ...dayInput, approvedLeaveParts: leavePartsOf(row.employee_uid) }, { holiday });
        }
        catch (error) {
          if (error.code !== 'RULE_YEAR_NOT_APPROVED') throw error;
          evaluation = { status: engine.STATUS.NO_DATA, isWorkday: true, lateMinutes: 0, earlyLeaveMinutes: 0, ruleVersion: null, reasons: ['rule_year_not_approved'], pendingPolicy: true };
        }
        if (legacy) evaluation.reasons = evaluation.reasons.filter((reason) => !/^(missing_|day_open|unassigned_scans)/.test(reason));
        const weekend = [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
        const classification = evaluation.isWorkday ? 'workday' : weekend ? 'weekend' : 'holiday';
        const status = evaluation.pendingPolicy || evaluation.status === engine.STATUS.NO_DATA ? 'pending'
          : evaluation.status === engine.STATUS.HOLIDAY ? 'holiday'
            : evaluation.status === engine.STATUS.LEAVE ? 'leave'
              : [engine.STATUS.LATE, engine.STATUS.LATE_AND_EARLY_LEAVE].includes(evaluation.status) ? 'late' : 'present';
        const computation = evaluation.pendingPolicy ? 'pending_policy' : evaluation.status === engine.STATUS.NO_DATA ? 'no_data' : 'calculated';
        await connection.query(`UPDATE daily_attendance SET status=?, day_classification=?, computation_status=?,
          is_late=?, late_minutes=?, early_minutes=?, rule_version_code=?, calculated_at=UTC_TIMESTAMP(),
          reconciliation_json=JSON_SET(IF(JSON_VALID(reconciliation_json), reconciliation_json, '{}'),
            '$.engineStatus', ?, '$.reasons', JSON_EXTRACT(?, '$')), updated_at=UTC_TIMESTAMP()
          WHERE employee_uid=? AND date=?`, [status, classification, computation, status === 'late' ? 1 : 0,
          evaluation.lateMinutes || 0, evaluation.earlyLeaveMinutes || 0, legacy ? row.rule_version_code : evaluation.ruleVersion,
          evaluation.pendingPolicy ? 'rule_year_not_approved' : evaluation.status, JSON.stringify(evaluation.reasons || []), row.employee_uid, date]);
      }
    }
    for (const period of periods) {
      const [year, month] = period.split('-').map(Number);
      const end = `${period}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')}`;
      const holidays = await holidayRepo.listApproved(`${period}-01`, end);
      const excluded = new Set(holidays.map((h) => h.date).filter((date) => {
        const day = new Date(`${date}T00:00:00Z`).getUTCDay(); return day > 0 && day < 6;
      })).size;
      const [people] = await connection.query('SELECT employee_uid, calculated_at, source_kind FROM monthly_summary WHERE year=? AND month=?', [year, month]);
      for (const { employee_uid: uid, calculated_at: calculatedAt, source_kind: sourceKind } of people) {
        // A legacy summary may contain attendance not represented by the remaining daily rows.
        // Never replace it with a smaller total merely because the calendar changed.
        if (!calculatedAt || sourceKind !== 'derived_from_daily_attendance' || protectedPeriods.has(`${uid}|${period}`)) {
          protectedSummaries += 1; continue;
        }
        const rows = (await attendance.findForEmployee(uid)).filter((row) => row.date.startsWith(period));
        const summary = deriveSummary(uid, year, month, rows);
        if (summary.expectedWorkingDays !== null) summary.expectedWorkingDays -= excluded;
        await attendance.upsertMonthly(summary);
      }
    }
    return { protectedSummaries, legacyRowsKeptOnOldRule: legacyRows };
  }
  function valid(body) {
    if (!engine.isCalendarDate(body.date) || typeof body.name !== 'string' || !body.name.trim() || body.name.length > 255
      || !['candidate', 'approved'].includes(body.status) || typeof body.sourceReference !== 'string'
      || !/^https:\/\//.test(body.sourceReference) || body.sourceReference.length > 255) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Date, name, status and HTTPS source are required');
    }
  }
  return {
    async list(auth, year) {
      await owner(auth);
      if (!/^\d{4}$/.test(String(year))) throw new HttpError(400, 'VALIDATION_ERROR', 'Year is required');
      return repositories.attendanceHolidays.listAll(`${year}-01-01`, `${year}-12-31`);
    },
    async recalculateYear(auth, year) {
      await owner(auth);
      return this.recalculateYearForOperator(year);
    },
    // Only the local operator CLI calls this entry point; HTTP callers use recalculateYear above.
    async recalculateYearForOperator(year) {
      if (!/^\d{4}$/.test(String(year))) throw new HttpError(400, 'VALIDATION_ERROR', 'Year is required');
      if (container.dataSource !== 'mariadb') throw new HttpError(503, 'DB_UNAVAILABLE', 'Recalculation requires MariaDB');
      return repositories.facescanRaw.withImportLock(async () => {
        await backup(container);
        const connection = await getPool(container.config.database).getConnection();
        try {
          await connection.beginTransaction();
          const holidayDates = await createAttendanceHolidayMariaDbRepository(connection).listApproved(`${year}-01-01`, `${year}-12-31`);
          const dates = [...new Set(holidayDates.map((row) => row.date))];
          const result = await recalculate(connection, dates);
          await connection.commit();
          return { dates: dates.length, ...result };
        } catch (error) { await connection.rollback(); throw error; }
        finally { connection.release(); }
      });
    },
    async change(auth, id, body, remove = false) {
      await owner(auth);
      if (container.dataSource !== 'mariadb') throw new HttpError(503, 'DB_UNAVAILABLE', 'Holiday management requires MariaDB');
      if (id && !/^\d+$/.test(String(id))) throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid holiday');
      if (!remove) valid(body);
      return repositories.facescanRaw.withImportLock(async () => {
        await backup(container);
        const connection = await getPool(container.config.database).getConnection();
        try {
          await connection.beginTransaction();
          let previous = null;
          if (id) {
            const [rows] = await connection.query("SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS date FROM attendance_holiday WHERE id=? AND scope IN ('national','university') FOR UPDATE", [id]);
            previous = rows[0];
            if (!previous) throw new HttpError(404, 'NOT_FOUND', 'Holiday not found');
          }
          if (remove) await connection.query('DELETE FROM attendance_holiday WHERE id=?', [id]);
          else if (id) await connection.query(`UPDATE attendance_holiday SET holiday_date=?, name=?, status=?, source_reference=?,
            source_system='owner', approved_by=?, approved_at=IF(?='approved', UTC_TIMESTAMP(), NULL), updated_at=UTC_TIMESTAMP() WHERE id=?`,
          [body.date, body.name.trim(), body.status, body.sourceReference, body.status === 'approved' ? auth.employeeUid : null, body.status, id]);
          else await connection.query(`INSERT INTO attendance_holiday (holiday_date,name,scope,status,source_system,source_reference,approved_by,approved_at,created_at,updated_at)
            VALUES (?,?,'university',?,'owner',?,?,IF(?='approved',UTC_TIMESTAMP(),NULL),UTC_TIMESTAMP(),UTC_TIMESTAMP())`,
          [body.date, body.name.trim(), body.status, body.sourceReference, body.status === 'approved' ? auth.employeeUid : null, body.status]);
          const result = await recalculate(connection, [...new Set([previous?.date, remove ? null : body.date].filter(Boolean))]);
          await connection.commit();
          return { saved: true, ...result };
        } catch (error) { await connection.rollback(); throw error; }
        finally { connection.release(); }
      });
    },
  };
}
module.exports = { createHolidayManagementService };

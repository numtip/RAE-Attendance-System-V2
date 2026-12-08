const { randomUUID } = require('node:crypto');
const { HttpError } = require('../utils/httpError');
const { assertCanRecordDay, approvedLeaveParts } = require('./attendanceRecordService');
const { isCalendarDate, bangkokToday } = require('../domain/attendanceRuleEngine');
const { classifyScans } = require('../domain/scanClassification');

/**
 * FaceScan raw -> attendance_events -> daily attendance.
 *
 * The chain had two finished halves and one missing step: scans were already ingested into
 * `staging_facescan_raw` with a resolved employee, the daily write path already evaluates AR-0001
 * and re-derives the month, and nothing promoted one into the other. This service is only the
 * promotion and the choice of two times; every rule, every column and the monthly summary belong
 * to `attendanceRecordService.recordDay`.
 */

function assertDate(date) {
  if (!isCalendarDate(date)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'date must be YYYY-MM-DD');
  }
}

/**
 * Event times come back as zone-less Bangkok wall clock (`2026-11-16T08:30:00`). `new Date()` on that
 * string uses the process timezone, which is UTC in the containers, so the stored first/last event
 * would land seven hours after the check-in written from the same scan. Pin the offset explicitly.
 */
function bangkokInstant(wallClock) {
  return new Date(`${String(wallClock).slice(0, 19)}+07:00`);
}

/**
 * Events -> the day's check-in / check-out under AR-0001-R1: the HIP "Daytime" windows decide (see
 * `domain/scanClassification.js`). A scan type a source may carry is ignored on purpose. Approved morning leave
 * widens the check-in window to 14:00 for that day.
 *
 * shortcut: events after midnight belong to the next date, so a night shift whose checkout lands at
 * 00:20 derives as a day without a check-out. Upgrade when overnight shifts become real.
 */
function classifyEvents(events, options = {}) {
  return classifyScans(events.map((event) => ({ time: String(event.eventTime).slice(11, 16) })), options);
}

function pickTimes(events, options = {}) {
  const { checkIn, checkOut } = classifyEvents(events, options);
  return { checkIn, checkOut };
}

function createFacescanAttendanceIngestionService({ repositories, recordService, clock = () => new Date() }) {
  return {
    async deriveDay(auth, employeeUid, date) {
      assertDate(date);

      // Scope is checked before the first insert: an out-of-scope caller must not be able to create
      // events as a side effect of being refused later.
      await assertCanRecordDay(auth, employeeUid, repositories);

      const employee = await repositories.employees.findByUid(employeeUid);
      if (!employee) throw new HttpError(404, 'NOT_FOUND', 'Employee was not found');

      // A replay must never silently replace a person's manual correction with scan-derived times.
      const existing = (await repositories.attendance.findForEmployee(employeeUid))
        .find((row) => String(row.date).slice(0, 10) === date);
      if (existing && ['API', 'MANUAL_CORRECTION'].includes(existing.sourceSystem)) {
        throw new HttpError(409, 'MANUAL_ATTENDANCE_PROTECTED', 'A manual attendance correction needs review');
      }

      const staging = await repositories.attendanceEvents.findResolvedStagingForDay(employeeUid, date);
      if (staging.length === 0) {
        // A day with no resolved scan is not stored at all: no scans is `pending`/`no_data`, and
        // absence is an HR decision this service must not make on its behalf.
        throw new HttpError(
          404,
          'NO_FACESCAN_EVENTS',
          'No resolved facescan events for this employee on this date',
        );
      }

      const now = new Date();
      for (const row of staging) {
        await repositories.attendanceEvents.insertEvent({
          eventUid: randomUUID(),
          employeeUid,
          stagingFacescanRawId: row.id,
          importBatchUid: row.importBatchUid,
          sourceSystem: row.sourceSystem,
          sourceEventKey: row.sourceEventKey,
          facescanId: row.facescanId,
          eventTime: row.checkTime,
          checkType: row.checkType,
          verifyCode: row.verifyCode,
          sensorId: row.sensorId,
          workCode: row.workCode,
          normalizedAt: now,
          createdAt: now,
        });
      }

      const events = await repositories.attendanceEvents.findDay(employeeUid, date);
      // Only APPROVED leave changes how the day is read; the same list is handed to the record service.
      const leaveParts = await approvedLeaveParts(repositories, employeeUid, date);
      const { checkIn, checkOut, basis, unassigned } = classifyEvents(events, { morningLeave: leaveParts.includes('AM') });

      const recorded = await recordService.recordDay(
        auth,
        employeeUid,
        date,
        { checkIn, checkOut },
        {
          source: 'FACESCAN',
          sourceSystem: 'FACESCAN',
          eventCount: events.length,
          scanBasis: basis,
          approvedLeaveParts: leaveParts,
          unassignedScans: unassigned,
          today: bangkokToday(clock()),
          firstEventAt: bangkokInstant(events[0].eventTime),
          lastEventAt: bangkokInstant(events[events.length - 1].eventTime),
        },
      );

      return { ...recorded, checkIn, checkOut, unassignedScans: unassigned, eventCount: events.length };
    },
  };
}

module.exports = { createFacescanAttendanceIngestionService, pickTimes, classifyEvents };

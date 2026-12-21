-- People who do not record attendance (e.g. directors added as leave approvers) are left out of the organization
-- attendance report, the division dashboard and the attendance analysis. 0 = counted (everyone today).
-- The owner sets it per person on /leave/committee; each change is written to employee_admin_audit.
-- Running this statement again leaves the same column. Rollback: database/rollbacks/041_employee_attendance_exempt.down.sql
ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS attendance_exempt TINYINT(1) NOT NULL DEFAULT 0 AFTER role;

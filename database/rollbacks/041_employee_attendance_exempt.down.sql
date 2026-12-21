-- Rollback for 041. Drops the flag: everyone is counted in the attendance reports again. Roll the backend back first.
ALTER TABLE employees DROP COLUMN IF EXISTS attendance_exempt;
DELETE FROM schema_migrations WHERE version = '041_employee_attendance_exempt.sql';

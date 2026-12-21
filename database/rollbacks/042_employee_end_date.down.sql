-- Rollback for 042. Drops the end date; people already `resigned` keep that status and leave every report, past ones too.
-- Roll the backend back first.
ALTER TABLE employees DROP COLUMN IF EXISTS end_date;
DELETE FROM schema_migrations WHERE version = '042_employee_end_date.sql';

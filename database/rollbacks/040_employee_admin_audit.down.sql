-- Rollback of 040: drops the audit trail of owner edits to people. The employees themselves are untouched.
DROP TABLE IF EXISTS employee_admin_audit;
DELETE FROM schema_migrations WHERE version = '040_employee_admin_audit.sql';

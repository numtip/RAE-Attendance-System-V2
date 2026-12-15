-- Rollback for 038_leave_request. Drops the request and its audit trail. Day rows already materialised into
-- employee_leave_record by an approval stay (they are identified by source_system = 'leave_request'); remove
-- them separately and deliberately if the approvals themselves must be undone:
--   DELETE FROM employee_leave_record WHERE source_system = 'leave_request';
DROP TABLE IF EXISTS leave_request_audit;
DROP TABLE IF EXISTS leave_request_attachment;
DROP TABLE IF EXISTS leave_request;
DELETE FROM schema_migrations WHERE version = '038_leave_request.sql';

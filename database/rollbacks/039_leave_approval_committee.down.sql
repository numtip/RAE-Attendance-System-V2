-- Rollback for 039_leave_approval_committee.
-- Requests filed under the committee model (status 'pending', stages in leave_request_stage) cannot be expressed in the
-- two-stage model of 038. They are set to 'cancelled' here so the column can return to the 038 enum; approved and
-- rejected requests keep their status and their day rows. Export leave_request_stage first if its signatures matter.
UPDATE leave_request SET status = 'cancelled' WHERE status = 'pending';
ALTER TABLE leave_request MODIFY COLUMN status ENUM('pending_checker', 'pending_director', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'pending_checker';
ALTER TABLE leave_request DROP COLUMN IF EXISTS current_stage;
ALTER TABLE leave_request_audit DROP COLUMN IF EXISTS stage_no;
DROP TABLE IF EXISTS leave_request_stage;
DROP TABLE IF EXISTS leave_approval_committee_audit;
DROP TABLE IF EXISTS leave_approval_committee;
DELETE FROM schema_migrations WHERE version = '039_leave_approval_committee.sql';

-- Leave approval committee ("ตอนที่ 4 คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ") for leave requests (migration 038).
--
-- 038 had two hard-wired stages (checker, director). From 039 a request passes up to FOUR roles in a fixed order,
-- and WHO holds each role is set per organisational unit (กอง = employee_org_membership.org_unit_code) by the owner:
--   1 section_checker     ผู้ตรวจสอบระดับงาน/สาขา/หลักสูตร        (ตรวจสอบ)
--   2 unit_head_checker   หัวหน้าผู้ตรวจสอบระดับหน่วยงาน          (ตรวจสอบ)
--   3 first_supervisor    ผู้บังคับบัญชาระดับต้น                  (เห็นชอบ)
--   4 senior_supervisor   ผู้บังคับบัญชาระดับสูง                  (อนุญาต, final)
-- A unit may leave roles 1-3 empty (they are skipped); role 4 is required before anyone in the unit can file.
-- Only the final approval writes approved employee_leave_record rows (unchanged from 038).
--
-- leave_approval_committee       current assignment, one person per role per unit, one role per person per unit.
-- leave_approval_committee_audit every change of an assignment (who set whom, before and after).
-- leave_request_stage            the committee AS IT WAS when the request was filed (assignee name and position are
--                                snapshots) plus each stage's decision, signer, note, date and drawn signature. A later
--                                change of committee never rewrites a request already in flight.
-- leave_request.current_stage    the stage_no waiting for a decision (NULL when decided); status 'pending' is the new
--                                waiting status. 'pending_checker' / 'pending_director' stay in the enum for rows written
--                                by 038 (they keep their checker_*/director_* columns, can be cancelled, not decided).
-- leave_request_audit.stage_no   which stage a decision belongs to.
-- Re-running is safe. Rollback: database/rollbacks/039_leave_approval_committee.down.sql

CREATE TABLE IF NOT EXISTS leave_approval_committee (
  org_unit_code VARCHAR(100) NOT NULL,
  role_code ENUM('section_checker', 'unit_head_checker', 'first_supervisor', 'senior_supervisor') NOT NULL,
  employee_uid VARCHAR(36) NOT NULL,
  updated_by_uid VARCHAR(36) NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (org_unit_code, role_code),
  UNIQUE KEY uk_leave_committee_person (org_unit_code, employee_uid),
  KEY idx_leave_committee_employee (employee_uid),
  CONSTRAINT fk_leave_committee_employee FOREIGN KEY (employee_uid) REFERENCES employees (employee_uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS leave_approval_committee_audit (
  id BIGINT NOT NULL AUTO_INCREMENT,
  org_unit_code VARCHAR(100) NOT NULL,
  role_code VARCHAR(30) NOT NULL,
  before_uid VARCHAR(36) NULL,
  after_uid VARCHAR(36) NULL,
  actor_uid VARCHAR(36) NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_leave_committee_audit_unit (org_unit_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS leave_request_stage (
  request_uid CHAR(36) NOT NULL,
  stage_no TINYINT NOT NULL,
  role_code ENUM('section_checker', 'unit_head_checker', 'first_supervisor', 'senior_supervisor') NOT NULL,
  assignee_uid VARCHAR(36) NOT NULL,
  assignee_name VARCHAR(160) NULL,
  assignee_position VARCHAR(160) NULL,
  decision ENUM('approved', 'rejected') NULL,
  note VARCHAR(200) NULL,
  signer_uid VARCHAR(36) NULL,
  signer_name VARCHAR(160) NULL,
  signer_position VARCHAR(160) NULL,
  decision_date DATE NULL,
  decided_at DATETIME NULL,
  signature MEDIUMTEXT NULL,
  PRIMARY KEY (request_uid, stage_no),
  KEY idx_leave_request_stage_assignee (assignee_uid),
  CONSTRAINT fk_leave_request_stage_request FOREIGN KEY (request_uid) REFERENCES leave_request (request_uid) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE leave_request
  ADD COLUMN IF NOT EXISTS current_stage TINYINT NULL AFTER status;

ALTER TABLE leave_request
  MODIFY COLUMN status ENUM('pending_checker', 'pending_director', 'pending', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'pending';

ALTER TABLE leave_request_audit
  ADD COLUMN IF NOT EXISTS stage_no TINYINT NULL AFTER action;

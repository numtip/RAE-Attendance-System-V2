-- Leave requests: an employee asks for leave, a checker verifies it, a director decides it.
--
-- This is the request side of leave. It is deliberately separate from employee_leave_record (the HIP-derived
-- day rows) and employee_leave (the official legacy rows). A request moves through:
--   pending_checker -> pending_director -> approved | rejected      (cancelled by the requester while pending)
-- and ONLY the final director approval materialises day rows into employee_leave_record
-- (source_system = 'leave_request', approval_status = 'approved'), in the same transaction as the decision, so
-- balances and attendance read one source of truth and a request never deducts anything before it is approved.
--
-- Privacy: `reason` is optional and capped at 200 characters (health detail can appear in free text); contact
-- address/phone and a drawn signature are intentionally not stored. The decision trail (who, when, what) is the
-- signature: every transition appends one row to leave_request_audit.
-- Re-running is safe (IF NOT EXISTS). Rollback: database/rollbacks/038_leave_request.down.sql

CREATE TABLE IF NOT EXISTS leave_request (
  request_uid CHAR(36) NOT NULL,
  employee_uid VARCHAR(36) NOT NULL,
  leave_type ENUM('personal', 'sick', 'vacation') NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  day_part ENUM('FULL', 'AM', 'PM') NOT NULL DEFAULT 'FULL',
  days DECIMAL(4,1) NOT NULL,
  reason VARCHAR(200) NULL,
  status ENUM('pending_checker', 'pending_director', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'pending_checker',
  checker_uid VARCHAR(36) NULL,
  checker_decision ENUM('verified', 'failed') NULL,
  checker_note VARCHAR(200) NULL,
  checker_at DATETIME NULL,
  director_uid VARCHAR(36) NULL,
  director_decision ENUM('approved', 'rejected') NULL,
  director_note VARCHAR(200) NULL,
  director_at DATETIME NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (request_uid),
  KEY idx_leave_request_employee (employee_uid, start_date),
  KEY idx_leave_request_status (status),
  CONSTRAINT fk_leave_request_employee FOREIGN KEY (employee_uid) REFERENCES employees (employee_uid),
  CONSTRAINT chk_leave_request_dates CHECK (start_date <= end_date),
  CONSTRAINT chk_leave_request_half_day CHECK (day_part = 'FULL' OR start_date = end_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS leave_request_audit (
  id BIGINT NOT NULL AUTO_INCREMENT,
  request_uid CHAR(36) NOT NULL,
  actor_uid VARCHAR(36) NOT NULL,
  action VARCHAR(20) NOT NULL,
  before_status VARCHAR(20) NULL,
  after_status VARCHAR(20) NOT NULL,
  note VARCHAR(200) NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_leave_request_audit_request (request_uid),
  KEY idx_leave_request_audit_actor (actor_uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

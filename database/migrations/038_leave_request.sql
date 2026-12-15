-- Leave requests for พนักงานส่วนงานจ้างเหมา (employees.employee_type = 'contract'), who have no online leave
-- system elsewhere (university and department staff use the MJU ERP). A request moves through:
--   pending_checker -> pending_director -> approved | rejected      (cancelled by the requester while pending)
-- and ONLY the final approval materialises day rows into employee_leave_record
-- (source_system = 'leave_request', approval_status = 'approved'), in the same transaction as the decision, so
-- balances and attendance read one source of truth and a request never deducts anything before it is approved.
--
-- The columns mirror the printed forms (แบบใบลาป่วย/ลากิจส่วนตัว and แบบใบลาพักผ่อน): contact address and phone,
-- the requester's drawn signature, and for each stage the signer's name and position AS THEY WERE at signing
-- (snapshots: a later change of position must not rewrite a signed form), decision, comment, date and signature.
-- Signatures are PNG data URLs, validated by the service (PNG magic bytes, bounded size and dimensions).
-- `reason` stays optional and capped at 200 characters (free text can carry health detail).
-- Attachments (e.g. a medical certificate) are stored in leave_request_attachment (PDF/JPEG/PNG, bounded).
-- Every transition appends one row to leave_request_audit.
-- Re-running is safe (IF NOT EXISTS). Rollback: database/rollbacks/038_leave_request.down.sql

CREATE TABLE IF NOT EXISTS leave_request (
  request_uid CHAR(36) NOT NULL,
  employee_uid VARCHAR(36) NOT NULL,
  leave_type ENUM('personal', 'sick', 'vacation') NOT NULL,
  request_date DATE NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  day_part ENUM('FULL', 'AM', 'PM') NOT NULL DEFAULT 'FULL',
  days DECIMAL(4,1) NOT NULL,
  reason VARCHAR(200) NULL,
  contact_address VARCHAR(200) NOT NULL,
  contact_phone VARCHAR(30) NOT NULL,
  requester_signature MEDIUMTEXT NOT NULL,
  status ENUM('pending_checker', 'pending_director', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'pending_checker',
  checker_uid VARCHAR(36) NULL,
  checker_name VARCHAR(160) NULL,
  checker_position VARCHAR(160) NULL,
  checker_decision ENUM('verified', 'failed') NULL,
  checker_note VARCHAR(200) NULL,
  checker_date DATE NULL,
  checker_at DATETIME NULL,
  checker_signature MEDIUMTEXT NULL,
  director_uid VARCHAR(36) NULL,
  director_name VARCHAR(160) NULL,
  director_position VARCHAR(160) NULL,
  director_decision ENUM('approved', 'rejected') NULL,
  director_note VARCHAR(200) NULL,
  director_date DATE NULL,
  director_at DATETIME NULL,
  director_signature MEDIUMTEXT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (request_uid),
  KEY idx_leave_request_employee (employee_uid, start_date),
  KEY idx_leave_request_status (status),
  CONSTRAINT fk_leave_request_employee FOREIGN KEY (employee_uid) REFERENCES employees (employee_uid),
  CONSTRAINT chk_leave_request_dates CHECK (start_date <= end_date),
  CONSTRAINT chk_leave_request_half_day CHECK (day_part = 'FULL' OR start_date = end_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS leave_request_attachment (
  attachment_uid CHAR(36) NOT NULL,
  request_uid CHAR(36) NOT NULL,
  file_name VARCHAR(120) NOT NULL,
  content_type VARCHAR(40) NOT NULL,
  size_bytes INT NOT NULL,
  content MEDIUMBLOB NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (attachment_uid),
  KEY idx_leave_request_attachment_request (request_uid),
  CONSTRAINT fk_leave_request_attachment_request FOREIGN KEY (request_uid) REFERENCES leave_request (request_uid) ON DELETE CASCADE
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

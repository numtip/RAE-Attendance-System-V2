-- Audit trail for the owner adding and editing people in the app (POST /employees, PATCH /employees/:uid).
-- One row per change: who (actor_uid), whom (employee_uid), and only the fields that changed (before/after JSON).
-- No FK on actor_uid/employee_uid on purpose: the trail must outlive a later removal of either person.
-- Re-running is safe. Rollback: database/rollbacks/040_employee_admin_audit.down.sql

CREATE TABLE IF NOT EXISTS employee_admin_audit (
  id BIGINT NOT NULL AUTO_INCREMENT,
  employee_uid VARCHAR(36) NOT NULL,
  action ENUM('create', 'update') NOT NULL,
  actor_uid VARCHAR(36) NOT NULL,
  before_json LONGTEXT NULL,
  after_json LONGTEXT NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_employee_admin_audit_employee (employee_uid, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Last day of employment. Set by the owner in the people form; the person then becomes `resigned` (no sign-in, not
-- pickable) but stays in the reports of every period that starts on or before this day. NULL = no end date.
-- Running this statement again leaves the same column. Rollback: database/rollbacks/042_employee_end_date.down.sql
ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS end_date DATE DEFAULT NULL AFTER hire_date;

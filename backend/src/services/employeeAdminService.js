const { HttpError } = require('../utils/httpError');
const { canonicalRole, ROLES } = require('./authorizationService');
const { allocateEmployeeUid } = require('../domain/employeeUidAllocation');
const { isCalendarDate, bangkokToday } = require('../domain/attendanceRuleEngine');

const TYPES = ['university', 'department', 'contract', 'procurement_academic'];
// [field, max length (matches the column), required on create]
const FIELDS = [
  ['employeeId', 50, true], ['titleTh', 30, false], ['firstNameTh', 100, true], ['lastNameTh', 100, true],
  ['email', 100, true], ['department', 100, true], ['position', 100, false],
];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE = /^[A-Za-z0-9._-]+$/;
const ROLES_SETTABLE = ['user', 'executive'];
const bad = (message) => new HttpError(400, 'VALIDATION_ERROR', message);

/** Trim and validate the fields present in `body` (all of them on create). Empty optional text becomes null. */
function clean(body, { create }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Body must be an object');
  const out = {};
  for (const [field, max, required] of FIELDS) {
    if (!create && !(field in body)) continue;
    const raw = body[field];
    if (raw !== undefined && raw !== null && typeof raw !== 'string') throw bad(`${field} must be text`);
    const value = (raw ?? '').trim();
    if (!value) {
      if (required) throw bad(`${field} is required`);
      out[field] = null;
      continue;
    }
    if (value.length > max) throw bad(`${field} is longer than ${max} characters`);
    out[field] = value;
  }
  if (out.employeeId && !CODE.test(out.employeeId)) throw bad('employeeId may contain only letters, digits, . _ -');
  if (out.email && !EMAIL.test(out.email)) throw bad('email is not valid');
  if (create && 'role' in body) throw bad('role is set after the person is added');
  if (create && !TYPES.includes(body.employeeType)) throw bad(`employeeType must be one of ${TYPES.join(', ')}`);
  if (!create && 'employeeType' in body) throw bad('employeeType cannot be changed here');
  if (create) out.employeeType = body.employeeType;
  return out;
}

function createEmployeeAdminService({ repositories, uuidFactory } = {}) {
  function guard(auth) {
    if (canonicalRole(auth?.role) !== ROLES.ADMIN) throw new HttpError(403, 'FORBIDDEN', 'Only an administrator manages people');
    // Fixture data has no write path for this: refuse instead of pretending it was saved.
    if (typeof repositories.employees.createPerson !== 'function') throw new HttpError(503, 'DB_UNAVAILABLE', 'Managing people requires MariaDB');
  }
  const CONFLICTS = {
    EMPLOYEE_ROLE_PROTECTED: 'The admin and manager roles are not changed from this screen',
    EMPLOYEE_HOLDS_SEAT: 'The person still holds an approval seat; give the seat to someone else first',
    EMPLOYEE_EMAIL_LINKED: 'The e-mail is bound to an approved SSO sign-in link; changing it would lock the person out',
  };
  const conflict = (error) => {
    if (error?.code === 'EMPLOYEE_DUPLICATE') {
      return new HttpError(409, 'EMPLOYEE_DUPLICATE', error.field === 'email' ? 'Email is already used by another person' : 'Employee code is already used by another person', { field: error.field });
    }
    return CONFLICTS[error?.code] ? new HttpError(409, error.code, CONFLICTS[error.code]) : error;
  };

  return {
    /** Add a person (active, role `user`). The uid is a new UUIDv4; nothing is matched or merged with anyone else. */
    async create(auth, body) {
      guard(auth);
      const person = clean(body, { create: true });
      const { employeeUid } = allocateEmployeeUid({ uuidFactory });
      try {
        await repositories.employees.createPerson({ employeeUid, ...person }, auth.employeeUid);
      } catch (error) { throw conflict(error); }
      return { employeeUid, ...person, status: 'active', role: 'user' };
    },

    /** Edit code, title, names, email, department, position, role (user/executive), attendanceExempt or endDate of one person. Status follows endDate; type is not editable here. */
    async update(auth, employeeUid, body) {
      guard(auth);
      const fields = clean(body, { create: false });
      if ('role' in body) {
        if (!ROLES_SETTABLE.includes(body.role)) throw bad(`role must be one of ${ROLES_SETTABLE.join(', ')}`);
        if (employeeUid === auth.employeeUid) throw bad('You cannot change your own role');
        fields.role = body.role;
      }
      if ('attendanceExempt' in body) {
        if (typeof body.attendanceExempt !== 'boolean') throw bad('attendanceExempt must be true or false');
        fields.attendanceExempt = Number(body.attendanceExempt); // the column is TINYINT; the repository compares with ===
      }
      if ('endDate' in body) {
        // Last day of employment; null reopens. Never a future day: the account closes as soon as this is saved.
        if (body.endDate !== null && (typeof body.endDate !== 'string' || !isCalendarDate(body.endDate) || body.endDate > bangkokToday())) {
          throw bad('endDate must be a real date (YYYY-MM-DD) that is not in the future, or null');
        }
        if (body.endDate && employeeUid === auth.employeeUid) throw bad('You cannot close your own account');
        fields.endDate = body.endDate;
      }
      if (!Object.keys(fields).length) throw bad('Nothing to change');
      let changed;
      try {
        changed = await repositories.employees.updatePerson(employeeUid, fields, auth.employeeUid);
      } catch (error) { throw conflict(error); }
      if (changed === null) throw new HttpError(404, 'NOT_FOUND', 'Employee was not found');
      return { employeeUid, changed };
    },
  };
}

module.exports = { createEmployeeAdminService };

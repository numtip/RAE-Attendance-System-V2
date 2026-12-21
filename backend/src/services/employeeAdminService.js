const { HttpError } = require('../utils/httpError');
const { canonicalRole, ROLES } = require('./authorizationService');
const { allocateEmployeeUid } = require('../domain/employeeUidAllocation');

const TYPES = ['university', 'department', 'contract', 'procurement_academic'];
// [field, max length (matches the column), required on create]
const FIELDS = [
  ['employeeId', 50, true], ['titleTh', 30, false], ['firstNameTh', 100, true], ['lastNameTh', 100, true],
  ['email', 100, true], ['department', 100, true], ['position', 100, false],
];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE = /^[A-Za-z0-9._-]+$/;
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
  const conflict = (error) => (error?.code === 'EMPLOYEE_DUPLICATE'
    ? new HttpError(409, 'EMPLOYEE_DUPLICATE', error.field === 'email' ? 'Email is already used by another person' : 'Employee code is already used by another person', { field: error.field })
    : error);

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

    /** Edit code, title, names, email, department or position of one person. Role, status and type are not editable here. */
    async update(auth, employeeUid, body) {
      guard(auth);
      const fields = clean(body, { create: false });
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

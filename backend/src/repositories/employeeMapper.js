function publicFields(row) {
  return {
    employeeUid: row.employeeUid,
    employeeId: row.employeeId,
    titleTh: row.titleTh ?? null,
    firstNameTh: row.firstNameTh,
    lastNameTh: row.lastNameTh,
    email: row.email,
    department: row.department,
    position: row.position,
    employeeType: row.employeeType,
    status: row.status,
    endDate: row.endDate ?? null,
    role: row.role,
    attendanceExempt: Boolean(row.attendanceExempt),
  };
}

module.exports = { publicFields };

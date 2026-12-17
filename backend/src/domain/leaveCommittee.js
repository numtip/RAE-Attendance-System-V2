/**
 * The four roles of "คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ" for a leave request, in the order a request passes them.
 * `stage` is the fixed stage number (1-4): a unit that leaves a role empty simply has no row for that number.
 * `kind` decides the wording of the decision: ตรวจสอบ (check) / เห็นชอบ (endorse) / อนุญาต (approve, the final stage).
 */
const COMMITTEE_ROLES = Object.freeze([
  { code: 'section_checker', stage: 1, kind: 'check', labelTh: 'ผู้ตรวจสอบระดับงาน/สาขา/หลักสูตร' },
  { code: 'unit_head_checker', stage: 2, kind: 'check', labelTh: 'หัวหน้าผู้ตรวจสอบระดับหน่วยงาน' },
  { code: 'first_supervisor', stage: 3, kind: 'endorse', labelTh: 'ผู้บังคับบัญชาระดับต้น' },
  { code: 'senior_supervisor', stage: 4, kind: 'approve', labelTh: 'ผู้บังคับบัญชาระดับสูง' },
]);

const FINAL_ROLE = 'senior_supervisor';
/** The "รูปแบบ" column of the committee table: every row here is assigned from the organisation's structure. */
const FORMAT_LABEL = 'โครงสร้าง';

const DECISION_LABEL = Object.freeze({
  check: { approved: 'ตรวจสอบแล้ว', rejected: 'ไม่ผ่านการตรวจสอบ' },
  endorse: { approved: 'เห็นชอบ', rejected: 'ไม่เห็นชอบ' },
  approve: { approved: 'อนุญาต', rejected: 'ไม่อนุญาต' },
});
/** The button / audit verb for approving at each kind of stage. */
const APPROVE_ACTION = Object.freeze({ check: 'verify', endorse: 'endorse', approve: 'approve' });

const roleByCode = (code) => COMMITTEE_ROLES.find((r) => r.code === code) || null;
const roleByStage = (stage) => COMMITTEE_ROLES.find((r) => r.stage === Number(stage)) || null;

module.exports = { COMMITTEE_ROLES, FINAL_ROLE, FORMAT_LABEL, DECISION_LABEL, APPROVE_ACTION, roleByCode, roleByStage };

import test from 'node:test';
import assert from 'node:assert/strict';
import { PUNCH_LABEL, dayStatusLabels } from '../src/utils/attendanceAnalytics.ts';
import { statusTone } from '../src/utils/thai.ts';

const label = (status) => ({ present: 'มาทำงาน', late: 'สาย', pending: 'ยังไม่มีข้อมูล' }[status] ?? status);

test('a missing check-in day is not shown as a plain "present" day', () => {
  const labels = dayStatusLabels({ status: 'present', missingCheckIn: true, missingCheckOut: false, adminReview: false }, label);
  assert.deepEqual(labels, ['ไม่มีเวลาเข้า']);
  assert.ok(!labels.includes('มาทำงาน'));
});

test('a missing check-out keeps the status and adds the flag; late stays visible next to it', () => {
  assert.deepEqual(dayStatusLabels({ status: 'present', missingCheckOut: true }, label), ['ไม่มีเวลาออก', 'มาทำงาน']);
  assert.deepEqual(dayStatusLabels({ status: 'late', missingCheckOut: true }, label), ['ไม่มีเวลาออก', 'สาย']);
});

test('an admin-review day says so and is not "no data"', () => {
  assert.deepEqual(dayStatusLabels({ status: 'pending', adminReview: true }, label), ['รอตรวจสอบสแกน']);
});

test('an unflagged day is unchanged', () => {
  assert.deepEqual(dayStatusLabels({ status: 'present' }, label), ['มาทำงาน']);
  assert.deepEqual(dayStatusLabels({ status: 'late', missingCheckIn: false, missingCheckOut: false, adminReview: false }, label), ['สาย']);
});

test('the flag labels are amber (need a person), never the green "ok" tone', () => {
  for (const text of Object.values(PUNCH_LABEL)) assert.equal(statusTone(text), 'late', text);
  assert.equal(statusTone('มาทำงาน'), 'ok');
});

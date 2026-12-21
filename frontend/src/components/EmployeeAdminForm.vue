<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { api } from '../api/client';
import ThaiDateInput from './ThaiDateInput.vue';
import type { EmployeeAdminInput, EmployeeAdminRole, EmployeeAdminType, LeaveCommitteeCandidate } from '../api/types';
import { errorMessageTh } from '../utils/i18n';

const props = defineProps<{ people: LeaveCommitteeCandidate[] }>();
const emit = defineEmits<{ saved: [text: string] }>();

const TYPES: { value: EmployeeAdminType; label: string }[] = [
  { value: 'university', label: 'พนักงานมหาวิทยาลัย' },
  { value: 'department', label: 'พนักงานส่วนงาน' },
  { value: 'contract', label: 'พนักงานส่วนงานจ้างเหมา' },
  { value: 'procurement_academic', label: 'นักวิชาการพัสดุ' },
];
const blank = (): EmployeeAdminInput => ({ employeeId: '', titleTh: '', firstNameTh: '', lastNameTh: '', email: '', department: '', position: '' });

/** '' = add a new person; otherwise the uid being edited. */
const editing = ref('');
const type = ref<EmployeeAdminType>('university');
const role = ref<string>('user');
const attendanceExempt = ref(false);
/** Last day of employment; the date only counts while `left` is ticked. */
const left = ref(false);
const endDate = ref('');
const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10); // Bangkok
const form = reactive<EmployeeAdminInput>(blank());
const busy = ref(false);
const error = ref<string | null>(null);

const current = computed(() => props.people.find((p) => p.employeeUid === editing.value) ?? null);
/** Admin and manager accounts are not moved from this screen (the server refuses too). */
const roleLocked = computed(() => !!current.value && !['user', 'executive'].includes(current.value.role));
watch(editing, () => {
  const p = current.value;
  Object.assign(form, p
    ? { employeeId: p.employeeId ?? '', titleTh: p.titleTh ?? '', firstNameTh: p.firstNameTh, lastNameTh: p.lastNameTh, email: p.email, department: p.department, position: p.position ?? '' }
    : blank());
  role.value = current.value?.role ?? 'user';
  attendanceExempt.value = current.value?.attendanceExempt ?? false;
  left.value = Boolean(current.value?.endDate);
  endDate.value = current.value?.endDate ?? today();
  error.value = null;
});

const missing = computed(() => !form.employeeId.trim() || !form.firstNameTh.trim() || !form.lastNameTh.trim() || !form.email.trim() || !form.department.trim());

async function save() {
  if (left.value && current.value && !current.value.endDate
    && !window.confirm(`บันทึกว่า ${form.firstNameTh} ${form.lastNameTh} พ้นสภาพแล้ว? จะเข้าระบบไม่ได้ทันที`)) return;
  busy.value = true;
  error.value = null;
  try {
    if (current.value) {
      const { changed } = await api.employeeUpdate(current.value.employeeUid, { ...form, attendanceExempt: attendanceExempt.value, ...(roleLocked.value ? {} : { endDate: left.value ? endDate.value : null }), ...(roleLocked.value ? {} : { role: role.value as EmployeeAdminRole }) });
      emit('saved', changed.length ? `แก้ไขข้อมูล ${form.firstNameTh} ${form.lastNameTh} แล้ว` : 'ไม่มีข้อมูลที่เปลี่ยนแปลง');
    } else {
      await api.employeeCreate({ ...form, employeeType: type.value });
      emit('saved', `เพิ่ม ${form.firstNameTh} ${form.lastNameTh} แล้ว — เลือกเป็นผู้พิจารณาได้ในช่องด้านล่าง`);
      Object.assign(form, blank());
    }
  } catch (e) {
    error.value = errorMessageTh(e, 'บันทึกข้อมูลบุคลากรไม่สำเร็จ');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <article class="card person">
    <h3>เพิ่ม/แก้ไขบุคลากร</h3>
    <p class="hint">ใช้เพิ่มผู้บริหารหรือผู้พิจารณาที่ยังไม่มีในระบบ และแก้ไขรหัส ชื่อ ตำแหน่งของคนที่มีอยู่ บุคคลที่เพิ่มจะนับเป็นพนักงานในรายงานด้วย และต้องผูกบัญชี SSO ก่อนจึงจะเข้าระบบเพื่ออนุมัติได้ การเปลี่ยนรหัสพนักงานมีผลกับการนำเข้าไฟล์บุคลากรครั้งต่อไป (จับคู่ด้วยรหัส) คนที่ผูก SSO แล้วแก้อีเมลไม่ได้ (จะเข้าระบบไม่ได้) การตั้งเป็นผู้บริหารจะให้สิทธิ์ระดับองค์กรด้วย และบันทึกประวัติทุกครั้ง</p>
    <label class="field">
      <span>เลือกคนที่จะแก้ไข</span>
      <select v-model="editing">
        <option value="">— เพิ่มบุคลากรใหม่ —</option>
        <option v-for="p in people" :key="p.employeeUid" :value="p.employeeUid">{{ [p.employeeId, p.name, p.endDate ? 'พ้นสภาพแล้ว' : null].filter(Boolean).join(' · ') }}</option>
      </select>
    </label>
    <div class="grid">
      <label class="field"><span>รหัสพนักงาน</span><input v-model="form.employeeId" maxlength="50" autocomplete="off" /></label>
      <label class="field"><span>คำนำหน้า (เช่น ผศ.ดร.)</span><input v-model="form.titleTh" maxlength="30" autocomplete="off" /></label>
      <label class="field"><span>ชื่อ (ไม่ใส่คำนำหน้า)</span><input v-model="form.firstNameTh" maxlength="100" autocomplete="off" /></label>
      <label class="field"><span>นามสกุล</span><input v-model="form.lastNameTh" maxlength="100" autocomplete="off" /></label>
      <label class="field"><span>ตำแหน่ง</span><input v-model="form.position" maxlength="100" autocomplete="off" /></label>
      <label class="field"><span>หน่วยงาน</span><input v-model="form.department" maxlength="100" autocomplete="off" /></label>
      <label class="field"><span>อีเมล (@mju.ac.th)</span><input v-model="form.email" type="email" maxlength="100" autocomplete="off" /></label>
      <label v-if="current" class="field">
        <span>บทบาทในระบบ</span>
        <select v-model="role" :disabled="roleLocked">
          <option value="user">พนักงาน</option>
          <option value="executive">ผู้บริหาร (เห็นข้อมูลระดับองค์กร)</option>
          <option v-if="roleLocked" :value="current.role" disabled>{{ current.role === 'admin' ? 'ผู้ดูแลระบบ' : current.role }} (เปลี่ยนที่นี่ไม่ได้)</option>
        </select>
      </label>
      <label v-if="!current" class="field">
        <span>ประเภทบุคลากร</span>
        <select v-model="type"><option v-for="t in TYPES" :key="t.value" :value="t.value">{{ t.label }}</option></select>
      </label>
    </div>
    <label v-if="current" class="check">
      <input v-model="attendanceExempt" type="checkbox" />
      <span>ไม่นับในรายงานลงเวลา (สำหรับผู้ที่ไม่ได้สแกนลงเวลา เช่น ผู้อำนวยการ)</span>
    </label>
    <label v-if="current && !roleLocked" class="check">
      <input v-model="left" type="checkbox" />
      <span>พ้นสภาพแล้ว (ลาออก/สิ้นสุดสัญญา) — เข้าระบบไม่ได้ แต่ยังอยู่ในรายงานของช่วงที่ทำงาน</span>
    </label>
    <ThaiDateInput v-if="current && !roleLocked && left" v-model="endDate" label="วันสุดท้ายที่เป็นพนักงาน" />
    <p v-if="error" class="callout" role="alert">{{ error }}</p>
    <div class="actions">
      <button type="button" class="btn btn--primary" :disabled="missing || busy" @click="save">{{ busy ? 'กำลังบันทึก…' : current ? 'บันทึกการแก้ไข' : 'เพิ่มบุคลากร' }}</button>
    </div>
  </article>
</template>

<style scoped>
.person { padding: 1rem 1.25rem; margin-bottom: 1.5rem; display: grid; gap: 1rem; }
.person h3 { margin: 0; }
.hint { margin: 0; color: var(--text-muted, #5b6b7b); font-size: 0.9rem; }
.grid { display: grid; gap: 0.85rem; grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr)); }
.grid .field, .person .field { min-width: 0; }
.grid input, .person select { width: 100%; max-width: 100%; min-width: 0; }
.check { display: flex; gap: 0.5rem; align-items: center; }
.actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
</style>

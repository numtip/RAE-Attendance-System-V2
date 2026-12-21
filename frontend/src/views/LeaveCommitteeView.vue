<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ApiError, api } from '../api/client';
import type { LeaveCommitteeRoleCode, LeaveCommittees, LeaveCommitteeUnit } from '../api/types';
import AsyncState from '../components/AsyncState.vue';
import EmployeeAdminForm from '../components/EmployeeAdminForm.vue';
import LeaveCommitteeTable from '../components/LeaveCommitteeTable.vue';
import PageHeader from '../components/PageHeader.vue';
import { errorMessageTh } from '../utils/i18n';

const loading = ref(true);
const error = ref<string | null>(null);
const data = ref<LeaveCommittees | null>(null);
const notice = ref<{ kind: 'ok' | 'error'; text: string } | null>(null);
const busy = ref<string | null>(null);
/** The select values, per unit then role: '' means nobody. Edited locally until the owner presses save. */
const draft = reactive<Record<string, Record<string, string>>>({});

function reset(unit: LeaveCommitteeUnit) {
  draft[unit.code] = Object.fromEntries(unit.assignments.map((a) => [a.roleCode, a.employeeUid ?? '']));
}
async function load(silent = false) {
  loading.value = !silent;
  error.value = null;
  try {
    data.value = await api.leaveCommittees();
    for (const unit of data.value.units) reset(unit);
  } catch (e) {
    data.value = null;
    error.value = e instanceof ApiError && e.status === 403 ? 'หน้านี้สำหรับผู้ดูแลระบบ (เจ้าของระบบ) เท่านั้น' : errorMessageTh(e, 'ไม่สามารถโหลดคณะกรรมการได้');
  } finally {
    loading.value = false;
  }
}

/** A person may hold only one role in a unit; the page says so before the server has to. */
function duplicate(unit: LeaveCommitteeUnit): string | null {
  const picked = Object.values(draft[unit.code] ?? {}).filter(Boolean);
  return new Set(picked).size === picked.length ? null : 'บุคคลหนึ่งดำรงตำแหน่งได้เพียงบทบาทเดียวในแต่ละกอง';
}
const dirty = (unit: LeaveCommitteeUnit) => unit.assignments.some((a) => (draft[unit.code]?.[a.roleCode] ?? '') !== (a.employeeUid ?? ''));
const missingFinal = (unit: LeaveCommitteeUnit) => !(draft[unit.code]?.senior_supervisor);

async function save(unit: LeaveCommitteeUnit) {
  busy.value = unit.code;
  notice.value = null;
  try {
    const assignments: Partial<Record<LeaveCommitteeRoleCode, string | null>> = {};
    for (const a of unit.assignments) assignments[a.roleCode] = draft[unit.code][a.roleCode] || null;
    const saved = await api.leaveCommitteeSave(unit.code, assignments);
    if (data.value) data.value.units = data.value.units.map((u) => (u.code === unit.code ? saved : u));
    reset(saved);
    notice.value = { kind: 'ok', text: `บันทึกคณะกรรมการ ${saved.nameTh} แล้ว — ใช้กับใบลาที่ยื่นต่อจากนี้ (ใบลาที่ยื่นไปแล้วยังใช้คณะกรรมการเดิม)` };
  } catch (e) {
    notice.value = { kind: 'error', text: errorMessageTh(e, 'บันทึกคณะกรรมการไม่สำเร็จ') };
  } finally {
    busy.value = null;
  }
}

/** After the owner added or edited a person: refresh the pick lists, but keep unsaved seat choices. */
async function personSaved(text: string) {
  const keep = JSON.parse(JSON.stringify(draft));
  await load(true);
  for (const code of Object.keys(keep)) if (draft[code]) Object.assign(draft[code], keep[code]);
  notice.value = { kind: 'ok', text };
}

const label = (c: { name: string | null; position: string | null; employeeId: string | null }) => [c.employeeId, c.name, c.position].filter(Boolean).join(' · ');
const preview = (unit: LeaveCommitteeUnit) => unit.assignments.filter((a) => a.employeeUid).map((a) => ({
  stage: a.stage, roleCode: a.roleCode, roleLabel: a.roleLabel, name: a.name, position: a.position, format: 'โครงสร้าง',
}));
const units = computed(() => data.value?.units ?? []);

onMounted(load);
</script>

<template>
  <section>
    <PageHeader
      eyebrow="การลา · ผู้ดูแลระบบ"
      title="คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ"
      subtitle="กำหนดผู้พิจารณาใบลาของพนักงานส่วนงานจ้างเหมาแต่ละกอง ใบลาจะผ่านบทบาทที่มีผู้ดำรงตำแหน่งตามลำดับ 1 → 4 บทบาทที่ว่างจะถูกข้าม แต่ต้องมี ‘ผู้บังคับบัญชาระดับสูง’ ก่อน จึงจะยื่นใบลาได้"
    />
    <p v-if="notice" class="callout" :role="notice.kind === 'error' ? 'alert' : 'status'">{{ notice.text }}</p>

    <AsyncState :loading="loading" :error="error" :empty="false">
      <template v-if="data">
        <EmployeeAdminForm :people="[...data.candidates, ...(data.former ?? [])]" @saved="personSaved" />
        <article v-for="unit in units" :key="unit.code" class="card unit">
          <header class="unit-head">
            <h3>{{ unit.nameTh }}</h3>
            <span class="chip" :class="unit.ready ? 'chip--ok' : 'chip--late'">{{ unit.ready ? 'พร้อมรับใบลา' : 'ยังไม่พร้อม — ไม่มีผู้บังคับบัญชาระดับสูง' }}</span>
          </header>
          <div class="seats">
            <label v-for="a in unit.assignments" :key="a.roleCode" class="field">
              <span>{{ a.stage }}. {{ a.roleLabel }}<em v-if="a.kind === 'approve'" class="field-hint">จำเป็น · ผู้อนุญาตขั้นสุดท้าย</em></span>
              <select v-model="draft[unit.code][a.roleCode]">
                <option value="">{{ a.kind === 'approve' ? '— ยังไม่กำหนด —' : '— ไม่มี (ข้ามขั้นนี้) —' }}</option>
                <option v-for="c in data.candidates" :key="c.employeeUid" :value="c.employeeUid">{{ label(c) }}</option>
              </select>
            </label>
          </div>
          <p v-if="duplicate(unit)" class="callout" role="alert">{{ duplicate(unit) }}</p>
          <p v-else-if="dirty(unit) && missingFinal(unit)" class="callout" role="status">ยังไม่ได้เลือกผู้บังคับบัญชาระดับสูง กองนี้จะยื่นใบลาไม่ได้จนกว่าจะกำหนด</p>
          <div class="actions">
            <button type="button" class="btn btn--primary" :disabled="!dirty(unit) || Boolean(duplicate(unit)) || busy !== null" @click="save(unit)">{{ busy === unit.code ? 'กำลังบันทึก…' : 'บันทึก' }}</button>
            <button type="button" class="btn" :disabled="!dirty(unit) || busy !== null" @click="reset(unit)">ยกเลิกการแก้ไข</button>
          </div>
          <LeaveCommitteeTable :rows="preview(unit)" empty="ยังไม่ได้กำหนดผู้พิจารณาในกองนี้" class="preview" />
        </article>
      </template>
    </AsyncState>
  </section>
</template>

<style scoped>
.unit { padding: 1rem 1.25rem; margin-bottom: 1.5rem; display: grid; gap: 1rem; }
.unit-head { display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; align-items: center; justify-content: space-between; }
.unit-head h3 { margin: 0; }
.seats { display: grid; gap: 0.85rem; grid-template-columns: repeat(auto-fit, minmax(min(18rem, 100%), 1fr)); }
.seats .field { min-width: 0; }
.seats select { width: 100%; max-width: 100%; min-width: 0; }
.actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
.preview { margin-bottom: 0; }
</style>

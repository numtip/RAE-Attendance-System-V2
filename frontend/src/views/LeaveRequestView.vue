<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api/client';
import type { LeaveRequestRow } from '../api/types';
import AsyncState from '../components/AsyncState.vue';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import PageHeader from '../components/PageHeader.vue';
import ThaiDateInput from '../components/ThaiDateInput.vue';
import { errorMessageTh } from '../utils/i18n';

const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const leaveType = ref<'personal' | 'sick' | 'vacation'>('personal');
const startDate = ref(today);
const endDate = ref(today);
const dayPart = ref<'FULL' | 'AM' | 'PM'>('FULL');
const reason = ref('');
const submitting = ref(false);
const notice = ref<{ kind: 'ok' | 'error'; text: string } | null>(null);

const loading = ref(true);
const error = ref<string | null>(null);
const rows = ref<LeaveRequestRow[]>([]);
const cancelling = ref<LeaveRequestRow | null>(null);
const cancelBusy = ref(false);

const singleDay = computed(() => startDate.value === endDate.value);
const problem = computed(() => {
  if (endDate.value < startDate.value) return 'วันที่สิ้นสุดต้องไม่ก่อนวันที่เริ่ม';
  if (dayPart.value !== 'FULL' && !singleDay.value) return 'การลาครึ่งวันต้องเป็นวันเดียว';
  if (reason.value.length > 200) return 'เหตุผลยาวเกิน 200 ตัวอักษร';
  return null;
});

function onStart() {
  if (endDate.value < startDate.value) endDate.value = startDate.value;
  if (!singleDay.value) dayPart.value = 'FULL';
}
function onEnd() {
  if (!singleDay.value) dayPart.value = 'FULL';
}

async function load() {
  loading.value = true;
  error.value = null;
  try {
    rows.value = (await api.leaveRequestsMine()).rows;
  } catch (e) {
    rows.value = [];
    error.value = errorMessageTh(e, 'ไม่สามารถโหลดใบลาได้');
  } finally {
    loading.value = false;
  }
}

async function submit() {
  notice.value = null;
  if (problem.value) { notice.value = { kind: 'error', text: problem.value }; return; }
  submitting.value = true;
  try {
    const created = await api.leaveRequestSubmit({
      leaveType: leaveType.value, startDate: startDate.value, endDate: endDate.value, dayPart: dayPart.value,
      ...(reason.value.trim() ? { reason: reason.value.trim() } : {}),
    });
    notice.value = { kind: 'ok', text: `ส่งใบลาแล้ว (${created.days} วันทำการ) — รอผู้ตรวจสอบพิจารณา` };
    reason.value = '';
    await load();
  } catch (e) {
    notice.value = { kind: 'error', text: errorMessageTh(e, 'ส่งใบลาไม่สำเร็จ') };
  } finally {
    submitting.value = false;
  }
}

async function confirmCancel() {
  if (!cancelling.value) return;
  cancelBusy.value = true;
  try {
    await api.leaveRequestCancel(cancelling.value.requestUid);
    notice.value = { kind: 'ok', text: 'ยกเลิกใบลาแล้ว' };
    cancelling.value = null;
    await load();
  } catch (e) {
    notice.value = { kind: 'error', text: errorMessageTh(e, 'ยกเลิกไม่สำเร็จ') };
    cancelling.value = null;
    await load();
  } finally {
    cancelBusy.value = false;
  }
}

const canCancel = (r: LeaveRequestRow) => r.status === 'pending_checker' || r.status === 'pending_director';
const chipClass = (r: LeaveRequestRow) => (r.status === 'approved' ? 'chip--ok' : r.status === 'rejected' || r.status === 'cancelled' ? 'chip--muted' : 'chip--late');

onMounted(load);
</script>

<template>
  <section>
    <PageHeader
      eyebrow="การลา"
      title="ยื่นใบลา"
      subtitle="ใบลาจะผ่านผู้ตรวจสอบและผู้อำนวยการตามลำดับ วันลาจะถูกนับก็ต่อเมื่อได้รับอนุมัติขั้นสุดท้ายแล้วเท่านั้น วันเสาร์-อาทิตย์และวันหยุดไม่ถูกนับเป็นวันลา"
    />

    <form class="card request-form" novalidate @submit.prevent="submit">
      <label class="field">
        <span>ประเภทการลา</span>
        <select v-model="leaveType">
          <option value="personal">ลากิจ</option>
          <option value="sick">ลาป่วย</option>
          <option value="vacation">ลาพักผ่อน</option>
        </select>
      </label>
      <ThaiDateInput v-model="startDate" label="วันที่เริ่มลา" :span="2" @update:model-value="onStart" />
      <ThaiDateInput v-model="endDate" label="วันที่สิ้นสุด" :span="2" @update:model-value="onEnd" />
      <label class="field">
        <span>ช่วงเวลา</span>
        <select v-model="dayPart" :disabled="!singleDay">
          <option value="FULL">เต็มวัน</option>
          <option value="AM">ครึ่งวันเช้า</option>
          <option value="PM">ครึ่งวันบ่าย</option>
        </select>
      </label>
      <label class="field">
        <span>เหตุผล<em class="field-hint">ไม่บังคับ · ไม่เกิน 200 ตัวอักษร · โปรดอย่าระบุรายละเอียดอาการเจ็บป่วย</em></span>
        <input v-model="reason" type="text" maxlength="200" />
      </label>
      <p v-if="problem" class="callout" role="alert">{{ problem }}</p>
      <div><button type="submit" class="btn btn--primary" :disabled="submitting || problem !== null">{{ submitting ? 'กำลังส่ง…' : 'ส่งใบลา' }}</button></div>
    </form>

    <p v-if="notice" class="callout" :role="notice.kind === 'error' ? 'alert' : 'status'">{{ notice.text }}</p>

    <h3>ใบลาของฉัน</h3>
    <AsyncState :loading="loading" :error="error" :empty="false">
      <p v-if="rows.length === 0" class="state state--empty">ยังไม่มีใบลา</p>
      <div v-else class="table-scroll">
        <table class="data-table">
          <thead><tr><th>วันที่ลา</th><th>ประเภท</th><th>วัน</th><th>สถานะ</th><th>ผลการพิจารณา</th><th></th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.requestUid">
              <td>{{ r.dateLabel }}<br /><span class="muted">{{ r.partLabel }}</span></td>
              <td>{{ r.typeLabel }}</td>
              <td>{{ r.days }}</td>
              <td><span class="chip" :class="chipClass(r)">{{ r.statusLabel }}</span></td>
              <td>
                <template v-if="r.checker">ผู้ตรวจสอบ: {{ r.checker.decision === 'verified' ? 'ตรวจสอบแล้ว' : 'ไม่ผ่านการตรวจสอบ' }}<template v-if="r.checker.note"> — {{ r.checker.note }}</template><br /></template>
                <template v-if="r.director">ผู้อำนวยการ: {{ r.director.decision === 'approved' ? 'อนุญาต' : 'ไม่อนุญาต' }}<template v-if="r.director.note"> — {{ r.director.note }}</template></template>
                <span v-if="!r.checker && !r.director" class="muted">—</span>
              </td>
              <td><button v-if="canCancel(r)" type="button" class="btn" @click="cancelling = r">ยกเลิก</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </AsyncState>

    <ConfirmDialog :open="cancelling !== null" title="ยืนยันการยกเลิกใบลา" confirm-label="ยืนยันยกเลิก" :busy="cancelBusy" @cancel="cancelling = null" @confirm="confirmCancel">
      <dl v-if="cancelling" class="dialog-facts">
        <dt>ประเภท</dt><dd>{{ cancelling.typeLabel }}</dd>
        <dt>วันที่</dt><dd>{{ cancelling.dateLabel }}</dd>
      </dl>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.request-form { display: grid; gap: 1rem; padding: 1rem 1.25rem; margin-bottom: 1.5rem; max-width: 42rem; }
</style>

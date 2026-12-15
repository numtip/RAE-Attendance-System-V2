<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ApiError, api, downloadLeaveRequestAttachment, openLeaveRequestForm } from '../api/client';
import type { LeaveRequestInbox, LeaveRequestRow } from '../api/types';
import AsyncState from '../components/AsyncState.vue';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import PageHeader from '../components/PageHeader.vue';
import SignaturePad from '../components/SignaturePad.vue';
import { errorMessageTh } from '../utils/i18n';

const loading = ref(true);
const error = ref<string | null>(null);
const notice = ref<{ kind: 'ok' | 'error'; text: string } | null>(null);
const data = ref<LeaveRequestInbox | null>(null);
const stage = ref<0 | 1>(0);
const notes = ref<Record<string, string>>({});
const pending = ref<{ row: LeaveRequestRow; action: 'approve' | 'reject' } | null>(null);
const signature = ref('');
const needSignature = ref(false);
const busy = ref(false);

const tabs = computed(() => [
  { key: 0 as const, label: `1. รอผู้ตรวจสอบ (${data.value?.counts[0] ?? 0})` },
  { key: 1 as const, label: `2. รอผู้อำนวยการ (${data.value?.counts[1] ?? 0})` },
]);
const secondStage = computed(() => stage.value === 1);
const approveLabel = computed(() => (secondStage.value ? 'อนุญาต' : 'ตรวจสอบถูกต้อง'));
const rejectLabel = computed(() => (secondStage.value ? 'ไม่อนุญาต' : 'ไม่ผ่านการตรวจสอบ'));

async function load() {
  loading.value = true;
  error.value = null;
  try {
    data.value = await api.leaveRequestInbox(stage.value);
  } catch (e) {
    data.value = null;
    error.value = e instanceof ApiError && e.status === 403
      ? 'หน้านี้สำหรับผู้ตรวจสอบหรือผู้อนุมัติที่ได้รับสิทธิ์เท่านั้น'
      : errorMessageTh(e, 'ไม่สามารถโหลดรายการได้');
  } finally {
    loading.value = false;
  }
}
function pick(next: 0 | 1) {
  stage.value = next;
  void load();
}

function ask(row: LeaveRequestRow, action: 'approve' | 'reject') {
  signature.value = '';
  needSignature.value = false;
  pending.value = { row, action };
}

async function confirm() {
  const current = pending.value;
  if (!current) return;
  if (!signature.value) { needSignature.value = true; return; }
  busy.value = true;
  notice.value = null;
  try {
    const note = notes.value[current.row.requestUid]?.trim();
    const result = await api.leaveRequestDecide(current.row.requestUid, current.action, signature.value, note || undefined);
    const final = result.request.status;
    notice.value = { kind: 'ok', text: final === 'approved' ? 'อนุญาตใบลาแล้ว วันลาถูกบันทึกเข้าระบบ' : final === 'pending_director' ? 'ตรวจสอบแล้ว ส่งต่อเพื่อพิจารณาสั่งการ' : 'บันทึกผลไม่อนุมัติแล้ว' };
  } catch (e) {
    notice.value = { kind: 'error', text: errorMessageTh(e, 'บันทึกผลไม่สำเร็จ') };
  } finally {
    busy.value = false;
    pending.value = null;
    await load();
  }
}

async function guard(action: () => Promise<void>) {
  try { await action(); } catch (e) { notice.value = { kind: 'error', text: errorMessageTh(e, 'ดำเนินการไม่สำเร็จ') }; }
}

onMounted(load);
</script>

<template>
  <section>
    <PageHeader
      eyebrow="ผู้ตรวจสอบ / ผู้อนุมัติ"
      title="ใบลารอพิจารณา"
      subtitle="ขั้นที่ 1 ผู้ตรวจสอบตรวจความถูกต้อง · ขั้นที่ 2 สั่งอนุญาตหรือไม่อนุญาต ทุกการตัดสินต้องเซ็นชื่อ ถูกบันทึกประวัติ และไม่สามารถพิจารณาใบลาของตนเองได้"
    />
    <p v-if="notice" class="callout" :role="notice.kind === 'error' ? 'alert' : 'status'">{{ notice.text }}</p>

    <div class="seg" role="group" aria-label="ขั้นตอนการพิจารณา">
      <button v-for="t in tabs" :key="t.key" type="button" class="seg-btn" :aria-pressed="stage === t.key" @click="pick(t.key)">{{ t.label }}</button>
    </div>

    <AsyncState :loading="loading" :error="error" :empty="false">
      <template v-if="data">
        <p v-if="data.rows.length === 0" class="state state--empty">ไม่มีใบลารอพิจารณาในขั้นนี้</p>
        <div v-else class="table-scroll">
          <table class="data-table">
            <thead><tr><th class="sticky-col">ผู้ลา</th><th>ประเภท</th><th>วันที่ลา</th><th>วัน</th><th>รายละเอียด</th><th>การพิจารณา</th></tr></thead>
            <tbody>
              <tr v-for="r in data.rows" :key="r.requestUid">
                <td class="sticky-col"><strong>{{ r.employeeName ?? 'ไม่พบข้อมูลพนักงาน' }}</strong><br /><span class="muted">{{ r.employeeId }}</span></td>
                <td>{{ r.typeLabel }}</td>
                <td>{{ r.dateLabel }}<br /><span class="muted">{{ r.partLabel }}</span></td>
                <td>{{ r.days }}</td>
                <td>
                  <span class="muted">เหตุผล:</span> {{ r.reason ?? '—' }}<br />
                  <span class="muted">ติดต่อ:</span> {{ r.contactAddress }} · {{ r.contactPhone }}
                  <template v-if="r.checker"><br /><span class="muted">ผู้ตรวจสอบ: {{ r.checker.name ?? '' }} — ตรวจสอบแล้ว<template v-if="r.checker.note"> ({{ r.checker.note }})</template></span></template>
                  <template v-if="r.attachments.length"><br /><span class="muted">แนบ:</span>
                    <button v-for="a in r.attachments" :key="a.attachmentUid" type="button" class="link" @click="guard(() => downloadLeaveRequestAttachment(r.requestUid, a.attachmentUid, a.fileName))">{{ a.fileName }}</button></template>
                  <br /><button type="button" class="link" @click="guard(() => openLeaveRequestForm(r.requestUid))">ดูแบบฟอร์ม (PDF)</button>
                </td>
                <td class="decide">
                  <input v-model="notes[r.requestUid]" class="note" type="text" maxlength="200" :placeholder="secondStage ? 'คำสั่ง/ข้อความ (ไม่บังคับ)' : 'ความเห็นผู้บังคับบัญชา (ไม่บังคับ)'" :aria-label="`ความเห็นสำหรับ ${r.employeeName ?? ''}`" />
                  <span class="actions">
                    <button type="button" class="btn btn--primary" :disabled="busy" @click="ask(r, 'approve')">{{ approveLabel }}</button>
                    <button type="button" class="btn" :disabled="busy" @click="ask(r, 'reject')">{{ rejectLabel }}</button>
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </AsyncState>

    <ConfirmDialog
      :open="pending !== null"
      :title="pending?.action === 'reject' ? `ยืนยัน: ${rejectLabel}` : `ยืนยัน: ${approveLabel}`"
      :confirm-label="pending?.action === 'reject' ? 'เซ็นและยืนยันไม่อนุมัติ' : 'เซ็นและยืนยัน'"
      :busy="busy"
      @cancel="pending = null"
      @confirm="confirm"
    >
      <dl v-if="pending" class="dialog-facts">
        <dt>ผู้ลา</dt><dd>{{ pending.row.employeeName ?? 'ไม่พบข้อมูลพนักงาน' }} ({{ pending.row.employeeId }})</dd>
        <dt>ประเภท</dt><dd>{{ pending.row.typeLabel }}</dd>
        <dt>วันที่</dt><dd>{{ pending.row.dateLabel }} · {{ pending.row.days }} วัน</dd>
        <template v-if="notes[pending.row.requestUid]?.trim()"><dt>ความเห็น</dt><dd>{{ notes[pending.row.requestUid] }}</dd></template>
      </dl>
      <SignaturePad v-model="signature" label="ลงชื่อผู้พิจารณา" />
      <p v-if="needSignature && !signature" class="callout" role="alert">กรุณาเซ็นชื่อก่อนยืนยัน</p>
      <p v-if="pending?.action === 'approve' && secondStage" class="muted">การอนุญาตจะบันทึกวันลาที่ได้รับอนุมัติเข้าระบบ และคำนวณข้อมูลเข้างานของวันนั้นใหม่</p>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.link { background: none; border: 0; color: var(--navy-3, #1d4ed8); text-decoration: underline; cursor: pointer; padding: 0 0.3rem; font: inherit; }
</style>

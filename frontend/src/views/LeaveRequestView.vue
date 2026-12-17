<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, downloadLeaveRequestAttachment, openLeaveRequestForm } from '../api/client';
import type { LeaveMyCommittee, LeaveRequestAttachmentInput, LeaveRequestRow } from '../api/types';
import AsyncState from '../components/AsyncState.vue';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import LeaveCommitteeTable from '../components/LeaveCommitteeTable.vue';
import PageHeader from '../components/PageHeader.vue';
import SignaturePad from '../components/SignaturePad.vue';
import ThaiDateInput from '../components/ThaiDateInput.vue';
import { errorMessageTh } from '../utils/i18n';

const MAX_FILES = 3;
const MAX_BYTES = 2 * 1024 * 1024;
const TYPES = ['application/pdf', 'image/jpeg', 'image/png'];

const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const leaveType = ref<'personal' | 'sick' | 'vacation'>('personal');
const startDate = ref(today);
const endDate = ref(today);
const dayPart = ref<'FULL' | 'AM' | 'PM'>('FULL');
const reason = ref('');
const contactAddress = ref('');
const contactPhone = ref('');
const signature = ref('');
const files = ref<File[]>([]);
const fileInput = ref<HTMLInputElement | null>(null);
const submitting = ref(false);
const notice = ref<{ kind: 'ok' | 'error'; text: string } | null>(null);

const loading = ref(true);
const error = ref<string | null>(null);
const rows = ref<LeaveRequestRow[]>([]);
const cancelling = ref<LeaveRequestRow | null>(null);
const cancelBusy = ref(false);
const committee = ref<LeaveMyCommittee | null>(null);

const singleDay = computed(() => startDate.value === endDate.value);
const problem = computed(() => {
  if (committee.value && !committee.value.ready) return committee.value.problem ?? 'ยังไม่มีคณะกรรมการพิจารณาใบลา';
  if (endDate.value < startDate.value) return 'วันที่สิ้นสุดต้องไม่ก่อนวันที่เริ่ม';
  if (dayPart.value !== 'FULL' && !singleDay.value) return 'การลาครึ่งวันต้องเป็นวันเดียว';
  if (reason.value.length > 200) return 'เหตุผลยาวเกิน 200 ตัวอักษร';
  if (!contactAddress.value.trim()) return 'กรุณาระบุที่อยู่ที่ติดต่อได้ระหว่างลา';
  if (!/^[0-9+\-() ]{6,30}$/.test(contactPhone.value.trim())) return 'กรุณาระบุหมายเลขโทรศัพท์ (ตัวเลขเท่านั้น เช่น 081-234-5678)';
  if (!signature.value) return 'กรุณาเซ็นชื่อ';
  return null;
});
const shown = ref(false); // show the validation message only after the first attempt

function onStart() {
  if (endDate.value < startDate.value) endDate.value = startDate.value;
  if (!singleDay.value) dayPart.value = 'FULL';
}
function onEnd() {
  if (!singleDay.value) dayPart.value = 'FULL';
}

function pickFiles(event: Event) {
  const chosen = Array.from((event.target as HTMLInputElement).files ?? []);
  const next = [...files.value, ...chosen];
  const tooMany = next.length > MAX_FILES;
  const wrong = chosen.find((f) => !TYPES.includes(f.type));
  const big = chosen.find((f) => f.size > MAX_BYTES);
  if (tooMany) notice.value = { kind: 'error', text: `แนบได้ไม่เกิน ${MAX_FILES} ไฟล์` };
  else if (wrong) notice.value = { kind: 'error', text: `ไฟล์ ${wrong.name}: รองรับเฉพาะ PDF, JPG, PNG` };
  else if (big) notice.value = { kind: 'error', text: `ไฟล์ ${big.name} ใหญ่เกิน 2 MB` };
  else { notice.value = null; files.value = next; }
  if (fileInput.value) fileInput.value.value = '';
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function loadCommittee() {
  try {
    committee.value = await api.leaveRequestCommittee();
  } catch {
    committee.value = null; // the form still works; the server refuses a request that has no committee
  }
}
async function load() {
  loading.value = true;
  error.value = null;
  void loadCommittee();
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
  shown.value = true;
  if (problem.value) return;
  submitting.value = true;
  try {
    const attachments: LeaveRequestAttachmentInput[] = [];
    for (const f of files.value) attachments.push({ fileName: f.name, contentType: f.type as LeaveRequestAttachmentInput['contentType'], dataBase64: await toBase64(f) });
    const created = await api.leaveRequestSubmit({
      leaveType: leaveType.value, startDate: startDate.value, endDate: endDate.value, dayPart: dayPart.value,
      contactAddress: contactAddress.value.trim(), contactPhone: contactPhone.value.trim(), signature: signature.value,
      ...(reason.value.trim() ? { reason: reason.value.trim() } : {}), ...(attachments.length ? { attachments } : {}),
    });
    notice.value = { kind: 'ok', text: `ส่งใบลาแล้ว (${created.days} วันทำการ) — รอ${created.statusLabel.replace(/^รอ/, '')}พิจารณา` };
    reason.value = '';
    signature.value = '';
    files.value = [];
    shown.value = false;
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
  } catch (e) {
    notice.value = { kind: 'error', text: errorMessageTh(e, 'ยกเลิกไม่สำเร็จ') };
  } finally {
    cancelBusy.value = false;
    cancelling.value = null;
    await load();
  }
}

async function guard(action: () => Promise<void>) {
  try { await action(); } catch (e) { notice.value = { kind: 'error', text: errorMessageTh(e, 'ดำเนินการไม่สำเร็จ') }; }
}

const canCancel = (r: LeaveRequestRow) => r.status === 'pending' || r.status === 'pending_checker' || r.status === 'pending_director';
const committeeRows = computed(() => (committee.value?.rows ?? []).map((r) => ({ stage: r.stage, roleCode: r.roleCode, roleLabel: r.roleLabel, name: r.name, position: r.position, format: r.format })));
const chipClass = (r: LeaveRequestRow) => (r.status === 'approved' ? 'chip--ok' : r.status === 'rejected' || r.status === 'cancelled' ? 'chip--muted' : 'chip--late');
const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;

onMounted(load);
</script>

<template>
  <section>
    <PageHeader
      eyebrow="การลา · พนักงานส่วนงานจ้างเหมา"
      title="ยื่นใบลา"
      subtitle="ใช้แทนแบบใบลาป่วย ลากิจส่วนตัว และแบบใบลาพักผ่อน ใบลาจะผ่านคณะกรรมการผู้ตรวจสอบ เห็นชอบ และอนุญาตของกองตามลำดับ วันลาจะถูกนับก็ต่อเมื่อได้รับอนุมัติขั้นสุดท้ายแล้วเท่านั้น วันเสาร์-อาทิตย์และวันหยุดไม่ถูกนับเป็นวันลา"
    />

    <LeaveCommitteeTable
      :rows="committeeRows"
      :empty="committee?.problem ?? 'กำลังโหลดคณะกรรมการ…'"
    />
    <p v-if="committee && !committee.ready" class="callout" role="alert">{{ committee.problem }} — ติดต่อผู้ดูแลระบบเพื่อกำหนดคณะกรรมการ</p>

    <form class="card request-form" novalidate @submit.prevent="submit">
      <label class="field">
        <span>ประเภทการลา</span>
        <select v-model="leaveType">
          <option value="personal">ลากิจส่วนตัว</option>
          <option value="sick">ลาป่วย</option>
          <option value="vacation">ลาพักผ่อน</option>
        </select>
      </label>
      <ThaiDateInput v-model="startDate" label="ตั้งแต่วันที่" :span="2" @update:model-value="onStart" />
      <ThaiDateInput v-model="endDate" label="ถึงวันที่" :span="2" @update:model-value="onEnd" />
      <label class="field">
        <span>ช่วงเวลา</span>
        <select v-model="dayPart" :disabled="!singleDay">
          <option value="FULL">เต็มวัน</option>
          <option value="AM">ครึ่งวันเช้า</option>
          <option value="PM">ครึ่งวันบ่าย</option>
        </select>
      </label>
      <label class="field">
        <span>เนื่องจาก / เหตุผล<em class="field-hint">ไม่บังคับ · ไม่เกิน 200 ตัวอักษร · โปรดอย่าระบุรายละเอียดอาการเจ็บป่วย</em></span>
        <input v-model="reason" type="text" maxlength="200" />
      </label>
      <label class="field">
        <span>ในระหว่างลาจะติดต่อข้าพเจ้าได้ที่ (ที่อยู่)</span>
        <input v-model="contactAddress" type="text" maxlength="200" autocomplete="street-address" required />
      </label>
      <label class="field">
        <span>หมายเลขโทรศัพท์</span>
        <input v-model="contactPhone" type="tel" maxlength="30" autocomplete="tel" inputmode="tel" required />
      </label>

      <div class="field">
        <span>เอกสารแนบ<em class="field-hint">ไม่บังคับ · เช่น ใบรับรองแพทย์ · PDF, JPG, PNG · ไม่เกิน {{ MAX_FILES }} ไฟล์ ไฟล์ละไม่เกิน 2 MB</em></span>
        <input ref="fileInput" type="file" accept="application/pdf,image/jpeg,image/png" multiple :disabled="files.length >= MAX_FILES" @change="pickFiles" />
        <ul v-if="files.length" class="files">
          <li v-for="(f, i) in files" :key="f.name + i">{{ f.name }} <span class="muted">({{ kb(f.size) }})</span>
            <button type="button" class="btn" :aria-label="`เอา ${f.name} ออก`" @click="files.splice(i, 1)">เอาออก</button></li>
        </ul>
      </div>

      <SignaturePad v-model="signature" label="ลงชื่อผู้ขอลา" />

      <p v-if="shown && problem" class="callout" role="alert">{{ problem }}</p>
      <div><button type="submit" class="btn btn--primary" :disabled="submitting">{{ submitting ? 'กำลังส่ง…' : 'ส่งใบลา' }}</button></div>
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
                <template v-for="st in r.stages.filter((x) => x.decision)" :key="st.stage">{{ st.roleLabel }}: {{ st.decisionLabel }}<template v-if="st.signer?.name"> ({{ st.signer.name }})</template><template v-if="st.note"> — {{ st.note }}</template><br /></template>
                <template v-if="r.checker">ผู้ตรวจสอบ: {{ r.checker.decision === 'verified' ? 'ตรวจสอบแล้ว' : 'ไม่ผ่านการตรวจสอบ' }}<template v-if="r.checker.note"> — {{ r.checker.note }}</template><br /></template>
                <template v-if="r.director">คำสั่ง: {{ r.director.decision === 'approved' ? 'อนุญาต' : 'ไม่อนุญาต' }}<template v-if="r.director.note"> — {{ r.director.note }}</template></template>
                <span v-if="!r.checker && !r.director && !r.stages.some((x) => x.decision)" class="muted">—</span>
                <template v-if="r.attachments.length"><br /><span class="muted">แนบ {{ r.attachments.length }} ไฟล์:</span>
                  <button v-for="a in r.attachments" :key="a.attachmentUid" type="button" class="link" @click="guard(() => downloadLeaveRequestAttachment(r.requestUid, a.attachmentUid, a.fileName))">{{ a.fileName }}</button></template>
              </td>
              <td class="actions">
                <button type="button" class="btn" @click="guard(() => openLeaveRequestForm(r.requestUid))">พิมพ์ใบลา</button>
                <button v-if="canCancel(r)" type="button" class="btn" @click="cancelling = r">ยกเลิก</button>
              </td>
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
.files { list-style: none; margin: 0.4rem 0 0; padding: 0; display: grid; gap: 0.3rem; }
.link { background: none; border: 0; color: var(--navy-3, #1d4ed8); text-decoration: underline; cursor: pointer; padding: 0 0.3rem; font: inherit; }
</style>

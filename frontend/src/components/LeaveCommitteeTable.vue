<script setup lang="ts">
/** "ตอนที่ 4 คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ": who will check, endorse and approve a request, in order. */
import type { LeaveCommitteeRoleCode, LeaveStageNo } from '../api/types';

export interface CommitteeTableRow {
  stage: LeaveStageNo;
  roleCode: LeaveCommitteeRoleCode;
  roleLabel: string;
  name: string | null;
  position?: string | null;
  format: string;
  /** Result shown after the form is filed ("ตรวจสอบแล้ว", "อนุญาต", …). */
  result?: string | null;
  current?: boolean;
}
defineProps<{ rows: CommitteeTableRow[]; showResult?: boolean; empty?: string }>();
</script>

<template>
  <section class="committee card" aria-labelledby="committee-title">
    <header class="committee-head">
      <h3 id="committee-title"><strong>ตอนที่ 4</strong> <span>คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ</span></h3>
    </header>
    <p v-if="rows.length === 0" class="state state--empty">{{ empty ?? 'ยังไม่ได้กำหนดคณะกรรมการ' }}</p>
    <div v-else class="table-scroll committee-scroll">
      <table class="data-table committee-table">
        <thead>
          <tr>
            <th class="idx" scope="col"><span class="sr-only">ลำดับ</span></th>
            <th scope="col">ชื่อ - สกุล</th>
            <th scope="col">ตำแหน่งการอนุญาต</th>
            <th scope="col">รูปแบบ</th>
            <th v-if="showResult" scope="col">ผลการพิจารณา</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.roleCode" :class="{ 'is-current': row.current }">
            <td class="idx">{{ row.stage }}</td>
            <td><strong>{{ row.name ?? 'ไม่ระบุชื่อ' }}</strong><template v-if="row.position"><br /><span class="muted">{{ row.position }}</span></template></td>
            <td>{{ row.roleLabel }}</td>
            <td>{{ row.format }}</td>
            <td v-if="showResult">{{ row.result ?? (row.current ? 'รอพิจารณา' : '—') }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.committee { padding: 0; margin-bottom: 1.5rem; overflow: hidden; }
.committee-head { padding: 0.9rem 1.25rem; border-bottom: 1px solid var(--border); }
.committee-head h3 { margin: 0; font-size: 1.05rem; font-weight: 400; color: var(--muted); }
.committee-head h3 strong { color: var(--text, inherit); font-weight: 700; }
.committee-scroll { border: 0; border-radius: 0; box-shadow: none; margin: 0.75rem 1.25rem 1.25rem; width: auto; }
.committee-table { border: 1px solid var(--border); }
.committee-table td, .committee-table th { border-right: 1px solid var(--border); }
.committee-table .idx { width: 2.25rem; text-align: center; color: var(--muted); }
.committee-table .is-current td { background: var(--late-bg); }
</style>

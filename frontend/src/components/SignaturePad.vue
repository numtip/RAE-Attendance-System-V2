<script setup lang="ts">
import { onMounted, ref } from 'vue';

// A drawn signature. The model is a PNG data URL, or '' while nothing has been drawn. Pointer events cover mouse,
// touch and pen; `touch-action: none` stops the page from scrolling while signing.
const model = defineModel<string>({ required: true });
defineProps<{ label?: string }>();

const WIDTH = 480;
const HEIGHT = 160;
const canvas = ref<HTMLCanvasElement | null>(null);
let drawing = false;
let last: { x: number; y: number } | null = null;

function context(): CanvasRenderingContext2D | null {
  return canvas.value ? canvas.value.getContext('2d') : null;
}

function reset() {
  const ctx = context();
  if (!ctx) return;
  ctx.clearRect(0, 0, WIDTH, HEIGHT);
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#111827';
}

function point(event: PointerEvent) {
  const rect = canvas.value!.getBoundingClientRect();
  return { x: ((event.clientX - rect.left) * WIDTH) / rect.width, y: ((event.clientY - rect.top) * HEIGHT) / rect.height };
}

function down(event: PointerEvent) {
  drawing = true;
  last = point(event);
  canvas.value!.setPointerCapture(event.pointerId);
  const ctx = context();
  if (ctx && last) { ctx.beginPath(); ctx.arc(last.x, last.y, 1.2, 0, Math.PI * 2); ctx.fill(); }
}
function move(event: PointerEvent) {
  if (!drawing || !last) return;
  const next = point(event);
  const ctx = context();
  if (!ctx) return;
  ctx.beginPath();
  ctx.moveTo(last.x, last.y);
  ctx.lineTo(next.x, next.y);
  ctx.stroke();
  last = next;
}
function up() {
  if (!drawing) return;
  drawing = false;
  last = null;
  model.value = canvas.value!.toDataURL('image/png');
}
function clear() {
  reset();
  model.value = '';
}

onMounted(reset);
</script>

<template>
  <div class="sig">
    <span v-if="label" class="sig-label">{{ label }}</span>
    <canvas
      ref="canvas"
      class="sig-canvas"
      :width="WIDTH"
      :height="HEIGHT"
      role="img"
      :aria-label="model ? 'ลายเซ็นที่วาดแล้ว' : 'พื้นที่เซ็นชื่อ — ใช้เมาส์หรือนิ้ววาดลายเซ็น'"
      @pointerdown.prevent="down"
      @pointermove.prevent="move"
      @pointerup="up"
      @pointercancel="up"
    />
    <div class="sig-bar">
      <span class="muted">{{ model ? 'เซ็นชื่อแล้ว' : 'ยังไม่ได้เซ็นชื่อ' }}</span>
      <button type="button" class="btn" @click="clear">เซ็นใหม่</button>
    </div>
  </div>
</template>

<style scoped>
.sig { display: grid; gap: 0.35rem; max-width: 30rem; }
.sig-label { font-weight: 500; }
.sig-canvas { width: 100%; aspect-ratio: 3 / 1; background: #fff; border: 1px dashed var(--border-strong, #9ca3af); border-radius: 0.5rem; touch-action: none; cursor: crosshair; }
.sig-bar { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; }
</style>

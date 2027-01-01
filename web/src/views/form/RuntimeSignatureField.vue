<script setup lang="ts">
import { computed, onMounted, ref, useAttrs, watch } from 'vue';
import { useFormRuntimeContext } from './runtime-context';

/**
 * 手写签名字段运行时适配（#59）：规则类型 `signaturePad` 以自定义组件薄封装接管，
 * 保持旧运行时 canvas 绘制交互、PNG data URL 值与预览/清除行为。
 */
defineOptions({ name: 'RuntimeSignatureField', inheritAttrs: false });

const props = defineProps<{
  modelValue?: unknown;
  disabled?: boolean;
  formCreateInject?: { rule?: { field?: string; title?: string } };
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: string | undefined): void;
}>();

const attrs = useAttrs();
const ctx = useFormRuntimeContext();
const canvasRef = ref<HTMLCanvasElement | null>(null);

const fieldName = computed(() => String(props.formCreateInject?.rule?.field ?? ''));
const testid = computed(() =>
  typeof attrs['data-testid'] === 'string' ? attrs['data-testid'] : `runtime-field-${fieldName.value}`,
);
const isDisabled = computed(() => props.disabled === true || ctx.state.readOnly === true);
const preview = computed(() => (typeof props.modelValue === 'string' && props.modelValue ? props.modelValue : ''));

interface Drawing {
  lastX: number;
  lastY: number;
}

let drawing: Drawing | null = null;
let restoreSeq = 0;
let lastPainted = '';

function clearCanvas(): void {
  const canvas = canvasRef.value;
  canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
  lastPainted = '';
}

/** 将已有 PNG data URL 重绘到 canvas：编辑态打开记录或外部回填时回显已有签名 */
function restoreSignature(value: unknown): void {
  const seq = ++restoreSeq;
  const canvas = canvasRef.value;
  if (!canvas) return;
  const url = typeof value === 'string' && /^data:image\//.test(value) ? value : '';
  if (!url) {
    clearCanvas();
    return;
  }
  if (url === lastPainted) return;
  clearCanvas();
  const image = new Image();
  image.onload = () => {
    if (seq !== restoreSeq || canvasRef.value !== canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    lastPainted = url;
  };
  image.src = url;
}

onMounted(() => restoreSignature(props.modelValue));

function prepareContext(): CanvasRenderingContext2D | null {
  const canvas = canvasRef.value;
  if (!canvas) return null;
  const context = canvas.getContext('2d');
  if (context) {
    context.lineWidth = 2;
    context.lineCap = 'round';
    context.strokeStyle = getComputedStyle(canvas).color || 'currentColor';
  }
  return context;
}

function signaturePoint(event: MouseEvent, canvas: HTMLCanvasElement): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.width > 0 ? ((event.clientX - rect.left) * canvas.width) / rect.width : 0,
    y: rect.height > 0 ? ((event.clientY - rect.top) * canvas.height) / rect.height : 0,
  };
}

function notifyChange(value: string | undefined): void {
  const handler = attrs.onChange;
  if (typeof handler === 'function') {
    (handler as (next: string | undefined) => void)(value);
  }
}

function startSignature(event: MouseEvent): void {
  if (isDisabled.value) return;
  // 取消进行中的异步回显，避免新落笔被旧图片覆盖
  restoreSeq += 1;
  const canvas = canvasRef.value;
  const context = prepareContext();
  if (!canvas || !context) return;
  const point = signaturePoint(event, canvas);
  drawing = { lastX: point.x, lastY: point.y };
}

function moveSignature(event: MouseEvent): void {
  if (!drawing || isDisabled.value) return;
  const canvas = canvasRef.value;
  const context = canvas?.getContext('2d');
  if (!canvas || !context) return;
  const point = signaturePoint(event, canvas);
  context.beginPath();
  context.moveTo(drawing.lastX, drawing.lastY);
  context.lineTo(point.x, point.y);
  context.stroke();
  drawing.lastX = point.x;
  drawing.lastY = point.y;
}

function endSignature(): void {
  if (!drawing) return;
  drawing = null;
  const canvas = canvasRef.value;
  if (!canvas) return;
  const url = canvas.toDataURL('image/png');
  lastPainted = url;
  emit('update:modelValue', url);
  notifyChange(url);
}

function clearSignature(): void {
  restoreSeq += 1;
  clearCanvas();
  emit('update:modelValue', undefined);
  notifyChange(undefined);
}

watch(() => props.modelValue, restoreSignature);
</script>

<template>
  <div class="runtime-signature" :data-testid="testid">
    <canvas
      ref="canvasRef"
      width="320"
      height="120"
      class="runtime-signature-canvas"
      :class="{ 'is-disabled': isDisabled }"
      :data-testid="`runtime-signature-${fieldName}`"
      @mousedown.prevent="startSignature"
      @mousemove="moveSignature"
      @mouseup="endSignature"
      @mouseleave="endSignature"
    />
    <div class="runtime-signature-actions">
      <span class="runtime-signature-tip">按住鼠标在画布上手写签名</span>
      <el-button
        v-if="!isDisabled"
        size="small"
        link
        type="danger"
        :data-testid="`runtime-signature-clear-${fieldName}`"
        @click="clearSignature"
      >
        清除
      </el-button>
    </div>
    <img
      v-if="preview"
      :src="preview"
      alt="签名预览"
      class="runtime-signature-preview"
      :data-testid="`runtime-signature-preview-${fieldName}`"
    />
  </div>
</template>

<style scoped>
.runtime-signature {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.runtime-signature-canvas {
  width: 320px;
  max-width: 100%;
  height: 120px;
  border: 1px dashed var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  cursor: crosshair;
  box-sizing: border-box;
}

.runtime-signature-canvas.is-disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.runtime-signature-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.runtime-signature-tip {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.runtime-signature-preview {
  max-width: 200px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
}
</style>

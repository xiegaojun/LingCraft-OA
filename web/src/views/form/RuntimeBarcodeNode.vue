<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import JsBarcode from 'jsbarcode';
import { useSettingsStore } from '@/stores/settings';
import { cssToken } from '@/utils/theme-tokens';
import type { FormBarcodeFormat } from '@/types/api';

/**
 * 表单运行时条形码节点（barCodeBox）：JsBarcode 渲染 SVG；颜色读取 --lc-code-* 扫码头令牌（深浅主题一致）；
 * 非法内容（如 EAN13 位数不足）显示错误态不崩溃。
 */
const props = defineProps<{
  content: string;
  format: FormBarcodeFormat;
  width: number;
  height: number;
  showText: boolean;
}>();

const svgRef = ref<SVGSVGElement | null>(null);
const error = ref('');
const settings = useSettingsStore();

async function render(): Promise<void> {
  await nextTick();
  const svg = svgRef.value;
  if (!svg) {
    return;
  }
  try {
    void settings.theme;
    svg.innerHTML = '';
    JsBarcode(svg, props.content, {
      format: props.format,
      width: props.width,
      height: props.height,
      displayValue: props.showText,
      lineColor: cssToken('--lc-code-dark'),
      background: cssToken('--lc-code-light'),
      margin: 6,
    });
    error.value = '';
  } catch (err) {
    error.value = err instanceof Error ? err.message : '条形码生成失败';
  }
}

onMounted(() => {
  void render();
});

watch(
  () => [props.content, props.format, props.width, props.height, props.showText, settings.theme],
  () => {
    void render();
  },
);
</script>

<template>
  <div class="runtime-barcode-node" data-testid="runtime-barcode" :data-barcode-state="error ? 'error' : 'ready'">
    <svg v-show="!error" ref="svgRef" class="runtime-barcode-svg" :data-testid="`runtime-barcode-svg`" />
    <div v-if="error" class="runtime-barcode-error" data-testid="runtime-barcode-error">
      条形码生成失败：{{ error }}
    </div>
  </div>
</template>

<style scoped>
.runtime-barcode-node {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  margin-bottom: 12px;
  padding: 8px 12px;
  border: 1px solid var(--lc-border);
  border-radius: 10px;
  background: var(--lc-surface-sunken);
  overflow-x: auto;
}

.runtime-barcode-svg {
  display: block;
  max-width: 100%;
  height: auto;
}

.runtime-barcode-error {
  padding: 4px 2px;
  color: var(--lc-danger);
  font-size: 12px;
}
</style>

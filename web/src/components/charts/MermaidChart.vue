<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { useSettingsStore } from '@/stores/settings';
import {
  renderMermaidSvg,
  summarizeMermaidError,
  type MermaidTheme,
} from '@/utils/mermaid-adapter';

/**
 * 共享 Mermaid 图表渲染组件（动态 import mermaid + securityLevel strict）：
 * 源码/配置/主题变化或应用双主题切换时重新渲染；非法源码显示错误态不崩溃。
 */
const props = withDefaults(
  defineProps<{
    source: string;
    config?: Record<string, unknown>;
    theme?: MermaidTheme;
  }>(),
  { config: () => ({}), theme: 'auto' },
);

const settings = useSettingsStore();
const svg = ref('');
const errorMessage = ref('');
const state = ref<'loading' | 'ready' | 'error'>('loading');
let requestSeq = 0;

async function renderDiagram(): Promise<void> {
  const seq = ++requestSeq;
  errorMessage.value = '';
  if (typeof props.source !== 'string' || props.source.trim() === '') {
    svg.value = '';
    errorMessage.value = 'Mermaid 渲染失败：源码不能为空';
    state.value = 'error';
    return;
  }
  state.value = 'loading';
  try {
    const result = await renderMermaidSvg(props.source, {
      theme: props.theme,
      appDark: settings.theme === 'dark',
      config: props.config,
    });
    if (seq !== requestSeq) {
      return;
    }
    svg.value = result.svg;
    state.value = 'ready';
  } catch (error) {
    if (seq !== requestSeq) {
      return;
    }
    svg.value = '';
    errorMessage.value = `Mermaid 渲染失败：${summarizeMermaidError(error)}`;
    state.value = 'error';
  }
}

watch(
  () => [props.source, props.theme, props.config, settings.theme],
  () => {
    void renderDiagram();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  requestSeq += 1;
});
</script>

<template>
  <div class="mermaid-chart" :data-mermaid-state="state">
    <div v-if="state === 'loading'" class="mermaid-chart-message" data-testid="mermaid-loading">渲染中…</div>
    <div v-else-if="state === 'error'" class="mermaid-chart-message mermaid-chart-error" data-testid="mermaid-error">
      {{ errorMessage }}
    </div>
    <!-- eslint-disable-next-line vue/no-v-html -->
    <div v-else class="mermaid-chart-svg" data-testid="mermaid-svg" v-html="svg" />
  </div>
</template>

<style scoped>
.mermaid-chart {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  width: 100%;
  min-height: 60px;
  overflow: auto;
}

.mermaid-chart-svg {
  width: 100%;
  display: flex;
  justify-content: center;
}

.mermaid-chart-svg :deep(svg) {
  max-width: 100%;
  height: auto;
}

.mermaid-chart-message {
  font-size: 12px;
  color: var(--lc-text-muted);
  padding: 8px;
  text-align: center;
}

.mermaid-chart-error {
  color: var(--lc-danger);
  white-space: pre-wrap;
  word-break: break-word;
  text-align: left;
  width: 100%;
}
</style>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { FormChartLayoutNode } from '@/types/api';
import { readChartPalette, useEChartRenderer, type ChartOption } from '@/utils/chart-adapter';
import { buildChartOption, isChartDataEmpty, type ChartSpec } from '@/utils/chart-options';

/**
 * 表单运行时图表节点（ECharts 10 种）：静态数据渲染、空数据占位、配置错误显示错误态不崩溃；
 * 画布/调色板/主题切换重绘复用共享适配器 useEChartRenderer + readChartPalette + buildChartOption。
 */
const props = defineProps<{ node: FormChartLayoutNode }>();

const canvasRef = ref<HTMLDivElement | null>(null);
const renderError = ref('');

const spec = computed<ChartSpec>(() => ({
  chartType: props.node.chartType,
  data: props.node.data,
  showLegend: props.node.showLegend,
  showLabel: props.node.showLabel,
  smooth: props.node.smooth,
  doughnut: props.node.doughnut,
}));

const evaluation = computed<{ state: 'ready' | 'empty' | 'error'; message: string }>(() => {
  try {
    buildChartOption(spec.value, readChartPalette());
    if (isChartDataEmpty(spec.value)) {
      return { state: 'empty', message: '' };
    }
    return { state: 'ready', message: '' };
  } catch (error) {
    return { state: 'error', message: error instanceof Error ? error.message : '图表配置错误' };
  }
});

const state = computed(() => (renderError.value ? 'error' : evaluation.value.state));
const errorText = computed(() => renderError.value || evaluation.value.message);

watch(
  () => props.node,
  () => {
    renderError.value = '';
  },
);

useEChartRenderer(canvasRef, {
  buildOption: (): ChartOption | null => {
    if (state.value !== 'ready') {
      return null;
    }
    return buildChartOption(spec.value, readChartPalette());
  },
  watchSources: () => [props.node],
  onError: (error) => {
    renderError.value = error instanceof Error ? error.message : '图表渲染失败';
  },
});
</script>

<template>
  <div
    class="runtime-chart-node"
    :data-testid="`runtime-chart-${node.chartType}`"
    :data-chart-type="node.chartType"
    :data-chart-state="state"
  >
    <div v-if="node.title" class="runtime-chart-title">{{ node.title }}</div>
    <div class="runtime-chart-body" :style="{ height: `${node.height}px` }">
      <div
        v-show="state === 'ready'"
        ref="canvasRef"
        class="runtime-chart-canvas"
        :data-testid="`runtime-chart-canvas-${node.chartType}`"
      />
      <div
        v-if="state === 'empty'"
        class="runtime-chart-message"
        :data-testid="`runtime-chart-empty-${node.chartType}`"
      >
        暂无数据
      </div>
      <div
        v-else-if="state === 'error'"
        class="runtime-chart-message runtime-chart-error"
        :data-testid="`runtime-chart-error-${node.chartType}`"
      >
        图表配置错误：{{ errorText }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.runtime-chart-node {
  width: 100%;
  min-width: 0;
  flex: 1 1 100%;
  box-sizing: border-box;
  margin-bottom: 14px;
  padding: 12px;
  border: 1px solid var(--lc-border);
  border-radius: 10px;
  background: var(--lc-surface-sunken);
}

.runtime-chart-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.runtime-chart-body {
  position: relative;
  width: 100%;
  min-height: 120px;
}

.runtime-chart-canvas {
  width: 100%;
  height: 100%;
}

.runtime-chart-message {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px;
  font-size: 12px;
  color: var(--lc-text-muted);
  text-align: center;
}

.runtime-chart-error {
  color: var(--lc-danger);
  word-break: break-word;
}
</style>

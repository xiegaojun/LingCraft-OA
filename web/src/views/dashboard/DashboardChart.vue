<script setup lang="ts">
import { computed, ref } from 'vue';
import type { DashboardChart, DashboardChartData } from '@/types/api';
import { readChartPalette, useEChartRenderer, type ChartOption } from '@/utils/chart-adapter';
import { formatMetricValue } from './dashboard-rules';

/**
 * 图表组件渲染（指标卡文本 / ECharts 柱状图、折线图、饼图）：
 * 看板设计器预览与看板运行时共用；data 为空表示尚未预览/加载。
 * 画布初始化/主题重绘/自适应/销毁复用共享适配器 useEChartRenderer 与 readChartPalette。
 */
const props = defineProps<{
  chart: DashboardChart;
  data?: DashboardChartData | null;
  loading?: boolean;
  error?: string;
}>();

const canvasRef = ref<HTMLDivElement | null>(null);
const isEchart = computed(() => props.chart.type !== 'metric');

const state = computed<'error' | 'loading' | 'idle' | 'empty' | 'ready'>(() => {
  if (props.error) {
    return 'error';
  }
  if (props.loading) {
    return 'loading';
  }
  if (!props.data) {
    return 'idle';
  }
  if (props.chart.type === 'metric') {
    const emptyMetric = props.data.rows.length === 0 && props.data.value === null;
    return emptyMetric ? 'empty' : 'ready';
  }
  return props.data.rows.length === 0 ? 'empty' : 'ready';
});

const seriesCount = computed(() => props.data?.rows.length ?? 0);

function buildOption(): ChartOption {
  const palette = readChartPalette();
  const rows = props.data?.rows ?? [];
  const labels = rows.map((row) => row.label);
  const values = rows.map((row) => row.value ?? 0);
  const type = props.chart.type;

  if (type === 'pie') {
    return {
      color: palette.colors,
      tooltip: { trigger: 'item', ...palette.tooltip },
      legend: { type: 'scroll', bottom: 0, textStyle: { fontSize: 11, color: palette.textStrong } },
      series: [
        {
          type: 'pie',
          radius: ['36%', '66%'],
          center: ['50%', '44%'],
          avoidLabelOverlap: true,
          label: { fontSize: 11, color: palette.textStrong },
          labelLine: { lineStyle: { color: palette.axis } },
          data: rows.map((row) => ({ name: row.label, value: row.value ?? 0 })),
        },
      ],
    };
  }

  const isLine = type === 'line';
  return {
    color: palette.colors,
    tooltip: { trigger: 'axis', ...palette.tooltip },
    grid: { left: 8, right: 12, top: 16, bottom: 8, containLabel: true },
    xAxis: {
      type: 'category',
      data: labels,
      axisLabel: { fontSize: 11, color: palette.text, hideOverlap: true },
      axisLine: { lineStyle: { color: palette.axis } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      axisLabel: { fontSize: 11, color: palette.text },
      splitLine: { lineStyle: { color: palette.grid } },
    },
    series: [
      isLine
        ? {
            type: 'line',
            data: values,
            smooth: true,
            symbolSize: 6,
            lineStyle: { width: 2 },
            areaStyle: { opacity: 0.1 },
          }
        : {
            type: 'bar',
            data: values,
            barMaxWidth: 36,
            itemStyle: { borderRadius: [4, 4, 0, 0] },
          },
    ],
  };
}

useEChartRenderer(canvasRef, {
  buildOption: () => {
    if (!isEchart.value || state.value !== 'ready') {
      return null;
    }
    return buildOption();
  },
  watchSources: () => [props.data, props.chart.type, state.value],
});
</script>

<template>
  <div
    class="dash-chart"
    :class="`dash-chart--${chart.type}`"
    :data-chart-id="chart.id"
    :data-chart-type="chart.type"
    :data-chart-state="state"
    :data-series-count="seriesCount"
  >
    <div v-if="state === 'error'" class="dash-chart-message dash-chart-error" data-testid="dashboard-chart-error">
      {{ error }}
    </div>
    <div v-else-if="state === 'loading'" class="dash-chart-message" data-testid="dashboard-chart-loading">加载中…</div>
    <div v-else-if="state === 'idle'" class="dash-chart-message" data-testid="dashboard-chart-idle">
      点击「预览」查看数据
    </div>
    <template v-else-if="chart.type === 'metric'">
      <div v-if="data && data.rows.length > 0" class="dash-metric-rows" data-testid="dashboard-metric-rows">
        <div v-for="(row, index) in data.rows" :key="index" class="dash-metric-row">
          <span class="dash-metric-row-label">{{ row.label }}</span>
          <span class="dash-metric-row-value">{{ formatMetricValue(row.value) }}</span>
        </div>
      </div>
      <div v-else class="dash-metric-value" data-testid="dashboard-metric-value">
        {{ formatMetricValue(data?.value) }}
      </div>
    </template>
    <template v-else>
      <div ref="canvasRef" class="dash-chart-canvas" data-testid="dashboard-chart-canvas"></div>
      <div v-if="state === 'empty'" class="dash-chart-message dash-chart-empty" data-testid="dashboard-chart-empty">
        暂无数据
      </div>
    </template>
  </div>
</template>

<style scoped>
.dash-chart {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.dash-chart-message {
  font-size: 12px;
  color: var(--lc-text-muted);
  text-align: center;
  padding: 8px;
}

.dash-chart-error {
  color: var(--lc-danger);
}

.dash-chart-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.dash-chart-canvas {
  width: 100%;
  height: 100%;
  min-height: 0;
}

.dash-chart--metric {
  padding: 4px 8px;
}

.dash-metric-value {
  font-size: 30px;
  font-weight: 700;
  line-height: 1.1;
  color: var(--lc-signal);
  font-variant-numeric: tabular-nums;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dash-metric-rows {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  max-height: 100%;
  overflow: auto;
  padding: 2px 4px;
  box-sizing: border-box;
}

.dash-metric-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  color: var(--lc-text-2);
}

.dash-metric-row-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dash-metric-row-value {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--lc-signal);
}
</style>

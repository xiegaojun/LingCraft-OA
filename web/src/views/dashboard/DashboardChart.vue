<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, PieChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { DashboardChart, DashboardChartData } from '@/types/api';
import { formatMetricValue } from './dashboard-rules';

echarts.use([BarChart, LineChart, PieChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer]);

/**
 * 图表组件渲染（指标卡文本 / ECharts 柱状图、折线图、饼图）：
 * 看板设计器预览与看板运行时共用；data 为空表示尚未预览/加载。
 */
const props = defineProps<{
  chart: DashboardChart;
  data?: DashboardChartData | null;
  loading?: boolean;
  error?: string;
}>();

type ChartInstance = ReturnType<typeof echarts.init>;
type ChartOption = Parameters<ChartInstance['setOption']>[0];

// 图表调色板（ECharts 画布无法读取 CSS 变量）：与 --lc-* 令牌保持同步（keep in sync with --lc-* tokens）
const PALETTE = ['#f5a524', '#34d399', '#a78bfa', '#f87171', '#fb923c', '#818cf8', '#facc15', '#e879f9'];

// 哑光控制台图表文字 / 提示框配色（与 --lc-* 令牌一致）
const CHART_TEXT = '#9fb0c8';
const CHART_TEXT_STRONG = '#cdd6e2';
const CHART_GRID = '#232b37';
const CHART_AXIS = '#2c3542';
const CHART_TOOLTIP = {
  backgroundColor: '#232b37',
  borderColor: '#3d4859',
  borderWidth: 1,
  textStyle: { color: '#e6ebf2', fontSize: 12 },
};

const canvasRef = ref<HTMLDivElement | null>(null);
let instance: ChartInstance | null = null;
let observer: ResizeObserver | null = null;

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
  const rows = props.data?.rows ?? [];
  const labels = rows.map((row) => row.label);
  const values = rows.map((row) => row.value ?? 0);
  const type = props.chart.type;

  if (type === 'pie') {
    return {
      color: PALETTE,
      tooltip: { trigger: 'item', ...CHART_TOOLTIP },
      legend: { type: 'scroll', bottom: 0, textStyle: { fontSize: 11, color: CHART_TEXT_STRONG } },
      series: [
        {
          type: 'pie',
          radius: ['36%', '66%'],
          center: ['50%', '44%'],
          avoidLabelOverlap: true,
          label: { fontSize: 11, color: CHART_TEXT_STRONG },
          labelLine: { lineStyle: { color: CHART_AXIS } },
          data: rows.map((row) => ({ name: row.label, value: row.value ?? 0 })),
        },
      ],
    };
  }

  const isLine = type === 'line';
  return {
    color: PALETTE,
    tooltip: { trigger: 'axis', ...CHART_TOOLTIP },
    grid: { left: 8, right: 12, top: 16, bottom: 8, containLabel: true },
    xAxis: {
      type: 'category',
      data: labels,
      axisLabel: { fontSize: 11, color: CHART_TEXT, hideOverlap: true },
      axisLine: { lineStyle: { color: CHART_AXIS } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      axisLabel: { fontSize: 11, color: CHART_TEXT },
      splitLine: { lineStyle: { color: CHART_GRID } },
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

function renderChart(): void {
  if (!isEchart.value || !canvasRef.value) {
    return;
  }
  const option = buildOption();
  if (state.value !== 'ready') {
    if (instance) {
      instance.clear();
    }
    return;
  }
  if (!instance) {
    instance = echarts.init(canvasRef.value);
  }
  instance.setOption(option, true);
}

watch(
  () => [props.data, props.chart.type, state.value],
  async () => {
    await nextTick();
    renderChart();
  },
);

onMounted(() => {
  if (canvasRef.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => {
      instance?.resize();
    });
    observer.observe(canvasRef.value);
  }
  renderChart();
});

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  instance?.dispose();
  instance = null;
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

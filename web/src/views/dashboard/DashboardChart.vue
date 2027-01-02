<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { DashboardCardMetricData, DashboardChart, DashboardChartData, DashboardChartRow } from '@/types/api';
import { readChartPalette, useEChartRenderer, type ChartOption } from '@/utils/chart-adapter';
import { buildChartOption } from '@/utils/chart-options';
import MermaidChart from '@/components/charts/MermaidChart.vue';
import { formatMetricValue } from './dashboard-rules';

/**
 * 图表组件渲染（看板设计器预览与看板运行时共用）：
 * - 指标卡/数据卡片：文本与多指标 DOM 展示；数据卡片指标配置维度时展示最新值与 sparkline 趋势/环比；
 * - ECharts：既有柱状图/折线图/饼图（保留原渲染路径并可选应用样式配置），
 *   新增面积/横向条形/漏斗/仪表盘/雷达/散点与自定义 option（复用共享 chart-options buildChartOption）；
 * - Mermaid：复用共享 MermaidChart（动态 import + securityLevel strict + 主题 auto 跟随双主题，非法源码显示错误态）。
 * 画布初始化/主题重绘/自适应/销毁复用共享适配器 useEChartRenderer 与 readChartPalette。
 */
const props = defineProps<{
  chart: DashboardChart;
  data?: DashboardChartData | null;
  loading?: boolean;
  error?: string;
}>();

const canvasRef = ref<HTMLDivElement | null>(null);
const renderError = ref('');
const isEchart = computed(() => !['metric', 'card', 'mermaid'].includes(props.chart.type));

/** 聚合类/数据卡片/指标卡的 `{ label, value }` 行（自定义图表 rows 为原始行，不参与聚合渲染） */
const aggregateRows = computed<DashboardChartRow[]>(() => {
  if (props.chart.type === 'custom') {
    return [];
  }
  return (props.data?.rows as DashboardChartRow[] | undefined) ?? [];
});

/** 自定义图表绑定数据源或定义变量时，最终 option 需由服务端求值（预览/数据接口返回 data.option） */
const needsCustomData = computed(() => {
  if (props.chart.type !== 'custom') {
    return false;
  }
  const custom = props.chart.custom;
  const hasVariables = Boolean(custom?.variables && Object.keys(custom.variables).length > 0);
  return hasVariables || Boolean(props.chart.formId);
});

const state = computed<'error' | 'loading' | 'idle' | 'empty' | 'ready'>(() => {
  if (props.error || renderError.value) {
    return 'error';
  }
  if (props.loading) {
    return 'loading';
  }
  const type = props.chart.type;
  if (type === 'mermaid') {
    return 'ready';
  }
  if (type === 'custom') {
    if (!needsCustomData.value) {
      return 'ready';
    }
    return props.data?.option ? 'ready' : 'idle';
  }
  if (!props.data) {
    return 'idle';
  }
  if (type === 'metric') {
    const emptyMetric = aggregateRows.value.length === 0 && props.data.value === null;
    return emptyMetric ? 'empty' : 'ready';
  }
  if (type === 'card') {
    return props.data.card && props.data.card.metrics.length > 0 ? 'ready' : 'empty';
  }
  if (type === 'gauge') {
    return props.data.value === null ? 'empty' : 'ready';
  }
  return aggregateRows.value.length === 0 ? 'empty' : 'ready';
});

const errorText = computed(() => props.error || renderError.value);

const seriesCount = computed(() => {
  const type = props.chart.type;
  if (type === 'card') {
    return props.data?.card?.metrics.length ?? 0;
  }
  if (type === 'gauge') {
    return props.data && props.data.value !== null ? 1 : 0;
  }
  if (type === 'mermaid' || type === 'custom') {
    return 0;
  }
  return aggregateRows.value.length;
});

// 图表配置变化（如修正自定义 option / Mermaid 源码）后清除上次渲染错误
watch(
  () => props.chart,
  () => {
    renderError.value = '';
  },
  { deep: true },
);

// ---------- 数据卡片展示辅助 ----------

const cardMetrics = computed<DashboardCardMetricData[]>(() => props.data?.card?.metrics ?? []);

function cardMetricValue(metric: DashboardCardMetricData): number | null {
  if (metric.rows.length > 0) {
    return metric.rows[metric.rows.length - 1].value;
  }
  return metric.value;
}

function cardMetricTrend(metric: DashboardCardMetricData): { direction: 'up' | 'down' | 'flat'; text: string } | null {
  if (metric.rows.length < 2) {
    return null;
  }
  const last = metric.rows[metric.rows.length - 1].value;
  const prev = metric.rows[metric.rows.length - 2].value;
  if (last === null || prev === null) {
    return null;
  }
  const delta = last - prev;
  if (delta === 0) {
    return { direction: 'flat', text: '0%' };
  }
  const direction = delta > 0 ? 'up' : 'down';
  if (prev === 0) {
    return { direction, text: `${delta > 0 ? '+' : ''}${formatMetricValue(delta)}` };
  }
  const pct = Math.round((delta / Math.abs(prev)) * 1000) / 10;
  return { direction, text: `${pct > 0 ? '+' : ''}${pct}%` };
}

function cardSparklinePoints(metric: DashboardCardMetricData): string {
  const rows: DashboardChartRow[] = metric.rows;
  if (rows.length < 2) {
    return '';
  }
  const values = rows.map((row) => row.value ?? 0);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * 100;
      const y = 22 - ((value - min) / span) * 20;
      return `${Math.round(x * 100) / 100},${Math.round(y * 100) / 100}`;
    })
    .join(' ');
}

// ---------- ECharts option ----------

function buildOption(): ChartOption {
  const palette = readChartPalette();
  const rows = aggregateRows.value;
  const labels = rows.map((row) => row.label);
  const values = rows.map((row) => row.value ?? 0);
  const type = props.chart.type;
  const style = props.chart.style;
  const title = props.chart.title.trim();

  if (type === 'custom') {
    // 绑定数据源/变量时使用服务端求值后的 option（占位符已替换为真实类型/插值），否则直接渲染原始 option
    const option = props.data?.option ?? props.chart.custom?.option;
    return buildChartOption({ chartType: 'custom', data: { option } }, palette);
  }

  if (type === 'pie') {
    const showLegend = style?.showLegend ?? true;
    const showLabel = style?.showLabel ?? true;
    const doughnut = style?.doughnut ?? true;
    return {
      color: palette.colors,
      tooltip: { trigger: 'item', ...palette.tooltip },
      legend: showLegend
        ? { type: 'scroll', bottom: 0, textStyle: { fontSize: 11, color: palette.textStrong } }
        : { show: false },
      series: [
        {
          type: 'pie',
          radius: doughnut ? ['36%', '66%'] : '66%',
          center: ['50%', '44%'],
          avoidLabelOverlap: true,
          label: { show: showLabel, fontSize: 11, color: palette.textStrong },
          labelLine: { show: showLabel, lineStyle: { color: palette.axis } },
          data: rows.map((row) => ({ name: row.label, value: row.value ?? 0 })),
        },
      ],
    };
  }

  if (type === 'line' || type === 'bar') {
    const isLine = type === 'line';
    const showLegend = style?.showLegend ?? false;
    const showLabel = style?.showLabel ?? false;
    const smooth = style?.smooth ?? true;
    const seriesName = title || '数值';
    return {
      color: palette.colors,
      tooltip: { trigger: 'axis', ...palette.tooltip },
      ...(showLegend
        ? { legend: { type: 'scroll', top: 0, textStyle: { fontSize: 11, color: palette.textStrong } } }
        : {}),
      grid: {
        left: 8,
        right: 12,
        top: showLegend ? 28 : 16,
        bottom: 8,
        outerBounds: { left: 8, right: 12, top: showLegend ? 28 : 16, bottom: 8 },
        outerBoundsContain: 'axisLabel',
      },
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
              name: seriesName,
              data: values,
              smooth,
              symbolSize: 6,
              lineStyle: { width: 2 },
              areaStyle: { opacity: 0.1 },
              label: { show: showLabel, position: 'top', fontSize: 11, color: palette.textStrong },
            }
          : {
              type: 'bar',
              name: seriesName,
              data: values,
              barMaxWidth: 36,
              itemStyle: { borderRadius: [4, 4, 0, 0] },
              label: { show: showLabel, position: 'top', fontSize: 11, color: palette.textStrong },
            },
      ],
    };
  }

  if (type === 'area' || type === 'stripe') {
    return buildChartOption(
      {
        chartType: type,
        data: { categories: labels, series: [{ name: title || '数值', data: values }] },
        showLegend: style?.showLegend,
        showLabel: style?.showLabel,
        smooth: style?.smooth,
      },
      palette,
    );
  }

  if (type === 'funnel') {
    return buildChartOption(
      {
        chartType: 'funnel',
        data: { items: rows.map((row) => ({ name: row.label, value: row.value ?? 0 })) },
        showLegend: style?.showLegend,
        showLabel: style?.showLabel,
      },
      palette,
    );
  }

  if (type === 'gauge') {
    return buildChartOption(
      {
        chartType: 'gauge',
        data: {
          value: props.data?.value ?? 0,
          min: props.chart.gauge?.min ?? 0,
          max: props.chart.gauge?.max ?? 100,
          name: title,
        },
      },
      palette,
    );
  }

  if (type === 'radar') {
    const maxValue = rows.reduce((max, row) => (row.value !== null && row.value > max ? row.value : max), 0);
    const indicatorMax = props.chart.radar?.max ?? (maxValue > 0 ? maxValue : 1);
    return buildChartOption(
      {
        chartType: 'radar',
        data: {
          indicators: rows.map((row) => ({ name: row.label, max: indicatorMax })),
          series: [{ name: title || '数值', data: values }],
        },
        showLegend: style?.showLegend,
        showLabel: style?.showLabel,
      },
      palette,
    );
  }

  if (type === 'scatter') {
    return buildChartOption(
      {
        chartType: 'scatter',
        data: {
          series: [{ name: title || '数据点', data: rows.map((row) => [row.x ?? 0, row.value ?? 0]) }],
        },
        showLegend: style?.showLegend,
        showLabel: style?.showLabel,
      },
      palette,
    );
  }

  return { series: [] };
}

useEChartRenderer(canvasRef, {
  buildOption: () => {
    if (!isEchart.value || state.value !== 'ready') {
      return null;
    }
    return buildOption();
  },
  watchSources: () => [props.data, props.chart, state.value],
  onError: (error) => {
    renderError.value = error instanceof Error ? error.message : '图表渲染失败';
  },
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
    :data-chart-count="chart.type === 'custom' && data?.count !== undefined ? data.count : undefined"
    :data-option-resolved="chart.type === 'custom' && data?.option ? 'true' : undefined"
  >
    <div v-if="state === 'error'" class="dash-chart-message dash-chart-error" data-testid="dashboard-chart-error">
      {{ errorText }}
    </div>
    <div v-else-if="state === 'loading'" class="dash-chart-message" data-testid="dashboard-chart-loading">加载中…</div>
    <div v-else-if="state === 'idle'" class="dash-chart-message" data-testid="dashboard-chart-idle">
      点击「预览」查看数据
    </div>
    <template v-else-if="chart.type === 'metric'">
      <div v-if="aggregateRows.length > 0" class="dash-metric-rows" data-testid="dashboard-metric-rows">
        <div v-for="(row, index) in aggregateRows" :key="index" class="dash-metric-row">
          <span class="dash-metric-row-label">{{ row.label }}</span>
          <span class="dash-metric-row-value">{{ formatMetricValue(row.value) }}</span>
        </div>
      </div>
      <div v-else class="dash-metric-value" data-testid="dashboard-metric-value">
        {{ formatMetricValue(data?.value) }}
      </div>
    </template>
    <template v-else-if="chart.type === 'card'">
      <div class="dash-card" data-testid="dashboard-card" :data-metric-count="cardMetrics.length">
        <div v-if="chart.card?.icon || chart.card?.description" class="dash-card-head">
          <span v-if="chart.card?.icon" class="dash-card-icon" data-testid="dashboard-card-icon">
            {{ chart.card.icon }}
          </span>
          <span v-if="chart.card?.description" class="dash-card-desc" data-testid="dashboard-card-description">
            {{ chart.card.description }}
          </span>
        </div>
        <div class="dash-card-metrics">
          <div
            v-for="(metric, index) in cardMetrics"
            :key="index"
            class="dash-card-metric"
            data-testid="dashboard-card-metric"
            :data-metric-index="index"
          >
            <div class="dash-card-metric-label" data-testid="dashboard-card-metric-label">
              {{ metric.label || `指标 ${index + 1}` }}
            </div>
            <div class="dash-card-metric-value-row">
              <span class="dash-card-metric-value" data-testid="dashboard-card-metric-value">
                {{ formatMetricValue(cardMetricValue(metric)) }}
              </span>
              <span v-if="chart.card?.unit" class="dash-card-unit" data-testid="dashboard-card-metric-unit">
                {{ chart.card.unit }}
              </span>
            </div>
            <div
              v-if="metric.rows.length >= 2"
              class="dash-card-trend"
              data-testid="dashboard-card-trend"
              :data-trend="cardMetricTrend(metric)?.direction ?? 'flat'"
            >
              <svg
                class="dash-card-sparkline"
                viewBox="0 0 100 24"
                preserveAspectRatio="none"
                aria-hidden="true"
                data-testid="dashboard-card-sparkline"
              >
                <polyline
                  :points="cardSparklinePoints(metric)"
                  fill="none"
                  stroke="var(--lc-chart-2)"
                  stroke-width="2"
                  vector-effect="non-scaling-stroke"
                />
              </svg>
              <span v-if="cardMetricTrend(metric)" class="dash-card-delta">
                {{ cardMetricTrend(metric)?.text }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </template>
    <template v-else-if="chart.type === 'mermaid'">
      <div class="dash-mermaid" data-testid="dashboard-mermaid">
        <MermaidChart
          :source="chart.mermaid?.source ?? ''"
          :config="chart.mermaid?.config ?? {}"
          :theme="chart.mermaid?.theme ?? 'auto'"
        />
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

.dash-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  height: 100%;
  padding: 4px 8px;
  box-sizing: border-box;
  overflow: auto;
}

.dash-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dash-card-icon {
  flex: none;
  font-size: 18px;
  line-height: 1;
}

.dash-card-desc {
  font-size: 12px;
  color: var(--lc-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dash-card-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
  gap: 8px;
  flex: 1;
  align-content: center;
}

.dash-card-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: 6px 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
}

.dash-card-metric-label {
  font-size: 11px;
  color: var(--lc-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dash-card-metric-value-row {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}

.dash-card-metric-value {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.15;
  color: var(--lc-signal);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dash-card-unit {
  flex: none;
  font-size: 11px;
  color: var(--lc-text-muted);
}

.dash-card-trend {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 16px;
}

.dash-card-sparkline {
  flex: 1;
  height: 18px;
  min-width: 0;
}

.dash-card-delta {
  flex: none;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--lc-text-muted);
}

.dash-card-trend[data-trend='up'] .dash-card-delta {
  color: var(--lc-success, var(--lc-chart-2));
}

.dash-card-trend[data-trend='down'] .dash-card-delta {
  color: var(--lc-danger);
}

.dash-mermaid {
  width: 100%;
  height: 100%;
  padding: 4px;
  box-sizing: border-box;
  overflow: auto;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>

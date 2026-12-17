import type { DashboardChartType, DashboardMetricAgg, FormField } from '@/types/api';

/** 看板图表配置规则（与服务端 dashboard 模块白名单保持一致） */
export const CHART_TYPES: DashboardChartType[] = ['metric', 'bar', 'line', 'pie'];

export const CHART_TYPE_LABELS: Record<DashboardChartType, string> = {
  metric: '指标卡',
  bar: '柱状图',
  line: '折线图',
  pie: '饼图',
};

export const METRIC_AGGS: DashboardMetricAgg[] = ['count', 'sum', 'avg', 'max', 'min'];

export const METRIC_AGG_LABELS: Record<DashboardMetricAgg, string> = {
  count: '计数',
  sum: '求和',
  avg: '平均值',
  max: '最大值',
  min: '最小值',
};

/** 设计器网格列数（与服务端布局校验一致） */
export const DASHBOARD_GRID_COLS = 12;

/** 可作为维度的字段：未隐藏且非多选（多选为 JSON 数组列，不支持分组） */
export function dimensionFields(fields: FormField[]): FormField[] {
  return fields.filter((field) => !field.hidden && field.type !== 'checkbox' && field.type !== 'multiSelect');
}

/** 可作为指标字段的字段：未隐藏的数值字段（sum/avg/max/min 仅支持 number） */
export function numericFields(fields: FormField[]): FormField[] {
  return fields.filter((field) => !field.hidden && field.type === 'number');
}

/** 可作为筛选条件的字段：未隐藏字段 */
export function filterableFields(fields: FormField[]): FormField[] {
  return fields.filter((field) => !field.hidden);
}

/** 指标/分组数值展示：最多两位小数，空值显示 — */
export function formatMetricValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return String(Math.round(value * 100) / 100);
}

/** 图表配置面板/卡片标题：标题为空时回退为图表类型名 */
export function chartDisplayTitle(type: DashboardChartType, title: string): string {
  const trimmed = title.trim();
  return trimmed || CHART_TYPE_LABELS[type];
}

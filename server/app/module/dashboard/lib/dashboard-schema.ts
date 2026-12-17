import { ApiError } from '../../../lib/api_response.ts';
import {
  buildFilterClauses,
  normalizeRecordFilters,
  type FilterOperator,
  type NormalizedRecordFilter,
} from '../../form/lib/record-query.ts';
import { quoteIdentifier, type FormField } from '../../form/lib/schema.ts';
import { formatDate, formatDateTime } from '../../form/lib/time.ts';

/**
 * 看板配置（GLOSSARY: 看板由图表组件组成的只读统计展示）。
 * 图表组件类型：指标卡（metric）、柱状图（bar）、折线图（line）、饼图（pie）。
 * 每个图表的数据源绑定一个表单 + 1 个维度字段（group by；指标卡可无）+ 1 个指标（count/sum/avg/max/min + 字段）
 * + 可选结构化筛选条件（与视图筛选共用运算符白名单，多条件 AND）。
 * 维度/指标/筛选字段一律按表单字段元数据白名单校验；聚合查询生成参数化 SQL（标识符加反引号、值走占位符）。
 */
export const DASHBOARD_CHART_TYPES = ['metric', 'bar', 'line', 'pie'] as const;
export type DashboardChartType = (typeof DASHBOARD_CHART_TYPES)[number];

export const DASHBOARD_CHART_TYPE_LABELS: Record<DashboardChartType, string> = {
  metric: '指标卡',
  bar: '柱状图',
  line: '折线图',
  pie: '饼图',
};

export const DASHBOARD_METRIC_AGGS = ['count', 'sum', 'avg', 'max', 'min'] as const;
export type DashboardMetricAgg = (typeof DASHBOARD_METRIC_AGGS)[number];

export const DASHBOARD_METRIC_AGG_LABELS: Record<DashboardMetricAgg, string> = {
  count: '计数',
  sum: '求和',
  avg: '平均值',
  max: '最大值',
  min: '最小值',
};

/** 设计器网格列数（grid-layout-plus 默认 12 列） */
export const DASHBOARD_GRID_COLS = 12;
/** 看板最多图表数 */
export const DASHBOARD_MAX_CHARTS = 50;
/** 维度分组查询最多返回的分组行数 */
export const DASHBOARD_GROUP_LIMIT = 1000;

const NAME_MAX_LENGTH = 64;
const CHART_TITLE_MAX_LENGTH = 64;
const LAYOUT_MAX_Y = 999;
const LAYOUT_MAX_H = 100;
const CHART_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const DEFAULT_LAYOUT = { w: 6, h: 4 };

export interface DashboardChartLayout {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DashboardChartMetric {
  agg: DashboardMetricAgg;
  /** count 无字段（null）；sum/avg/max/min 为数值字段名 */
  field: string | null;
}

export interface DashboardChartFilter {
  field: string;
  operator: FilterOperator;
  value: unknown;
}

export interface DashboardChart {
  id: string;
  type: DashboardChartType;
  title: string;
  layout: DashboardChartLayout;
  formId: number;
  /** 维度字段（group by）；指标卡可为 null，其余图表必填 */
  dimension: string | null;
  metric: DashboardChartMetric;
  filters: DashboardChartFilter[];
}

export function requireDashboardObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, '请求参数格式错误');
  }
  return input as Record<string, unknown>;
}

export function parseDashboardName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入看板名称');
  }
  const name = value.trim();
  if (name.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `看板名称不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

export function parseChartType(value: unknown): DashboardChartType {
  if (value === undefined || value === null || value === '') {
    throw new ApiError(400, '请选择图表类型');
  }
  if (typeof value !== 'string' || !(DASHBOARD_CHART_TYPES as readonly string[]).includes(value)) {
    throw new ApiError(400, `不支持的图表类型「${String(value)}」`);
  }
  return value as DashboardChartType;
}

export function parseChartTitle(value: unknown): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '图表标题必须是字符串');
  }
  const title = value.trim();
  if (title.length > CHART_TITLE_MAX_LENGTH) {
    throw new ApiError(400, `图表标题不能超过 ${CHART_TITLE_MAX_LENGTH} 个字符`);
  }
  return title;
}

/**
 * 图表标识：显式 id 须为 1-64 位的字母/数字/下划线/连字符且不重复；缺省时按位置生成 chart-<n>。
 */
export function parseChartId(value: unknown, index: number, used: Set<string>): string {
  let id: string;
  if (value === undefined || value === null || value === '') {
    let counter = index + 1;
    while (used.has(`chart-${counter}`)) {
      counter += 1;
    }
    id = `chart-${counter}`;
  } else {
    if (typeof value !== 'string' || !CHART_ID_PATTERN.test(value.trim())) {
      throw new ApiError(400, '图表标识不合法');
    }
    id = value.trim();
  }
  if (used.has(id)) {
    throw new ApiError(400, `图表标识「${id}」重复`);
  }
  used.add(id);
  return id;
}

/** 网格布局：x/y/w/h 整数，w 1-12，x + w 不超过 12 列；缺省按位置给默认布局 */
export function parseChartLayout(value: unknown, index: number): DashboardChartLayout {
  if (value === undefined || value === null) {
    return { x: 0, y: index * 4, ...DEFAULT_LAYOUT };
  }
  const error = new ApiError(400, `第 ${index + 1} 个图表布局不合法`);
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw error;
  }
  const raw = value as Record<string, unknown>;
  const { x, y, w, h } = raw;
  const isInteger = (item: unknown): item is number => typeof item === 'number' && Number.isInteger(item);
  if (!isInteger(x) || !isInteger(y) || !isInteger(w) || !isInteger(h)) {
    throw error;
  }
  if (
    x < 0 ||
    y < 0 ||
    w < 1 ||
    h < 1 ||
    w > DASHBOARD_GRID_COLS ||
    x + w > DASHBOARD_GRID_COLS ||
    y > LAYOUT_MAX_Y ||
    h > LAYOUT_MAX_H
  ) {
    throw error;
  }
  return { x, y, w, h };
}

/** 图表数据源表单 id：正整数或纯数字字符串 */
export function parseChartFormId(value: unknown): number {
  let id: number;
  if (typeof value === 'number') {
    id = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    id = Number(value.trim());
  } else {
    throw new ApiError(400, '请选择图表数据源表单');
  }
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(400, '请选择图表数据源表单');
  }
  return id;
}

/**
 * 维度字段（group by）：按表单字段元数据白名单校验；指标卡可为空（无维度），其余图表必填。
 * 字段须存在且未隐藏；多选字段（JSON 数组列）不支持作为维度。
 */
export function parseChartDimension(
  value: unknown,
  type: DashboardChartType,
  fields: FormField[],
): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) {
    if (type === 'metric') {
      return null;
    }
    throw new ApiError(400, `「${DASHBOARD_CHART_TYPE_LABELS[type]}」需要选择维度字段`);
  }
  const field = fields.find((item) => item.name === name);
  if (!field) {
    throw new ApiError(400, `维度字段「${name}」不存在`);
  }
  if (field.hidden) {
    throw new ApiError(400, `维度字段「${field.label}」已隐藏`);
  }
  if (field.type === 'checkbox' || field.type === 'multiSelect') {
    throw new ApiError(400, `字段「${field.label}」不支持作为维度`);
  }
  return name;
}

/**
 * 指标：agg 取 count/sum/avg/max/min 白名单；
 * count 不需要字段（指定字段视为非法）；sum/avg/max/min 必须指定数值字段（number）且未隐藏。
 */
export function parseChartMetric(value: unknown, fields: FormField[]): DashboardChartMetric {
  if (value === undefined || value === null) {
    throw new ApiError(400, '请配置指标');
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(400, '图表指标配置错误');
  }
  const raw = value as Record<string, unknown>;
  const aggRaw = raw.agg;
  if (aggRaw === undefined || aggRaw === null || aggRaw === '') {
    throw new ApiError(400, '请选择指标统计方式');
  }
  if (typeof aggRaw !== 'string' || !(DASHBOARD_METRIC_AGGS as readonly string[]).includes(aggRaw)) {
    throw new ApiError(400, `不支持的指标统计方式「${String(aggRaw)}」`);
  }
  const agg = aggRaw as DashboardMetricAgg;
  const fieldRaw = raw.field;
  if (agg === 'count') {
    if (fieldRaw !== undefined && fieldRaw !== null && fieldRaw !== '') {
      throw new ApiError(400, '「计数」指标不能指定字段');
    }
    return { agg: 'count', field: null };
  }
  const fieldName = typeof fieldRaw === 'string' ? fieldRaw.trim() : '';
  if (!fieldName) {
    throw new ApiError(400, '请选择指标字段');
  }
  const field = fields.find((item) => item.name === fieldName);
  if (!field) {
    throw new ApiError(400, `指标字段「${fieldName}」不存在`);
  }
  if (field.hidden) {
    throw new ApiError(400, `指标字段「${field.label}」已隐藏`);
  }
  if (field.type !== 'number') {
    throw new ApiError(400, `字段「${field.label}」不是数值字段，不支持聚合「${DASHBOARD_METRIC_AGG_LABELS[agg]}」`);
  }
  return { agg, field: fieldName };
}

/**
 * 结构化筛选条件（可选）：与视图筛选共用白名单（字段必须存在且未隐藏，运算符按字段类型白名单，值按字段类型规范化），
 * 多条件 AND；返回规范化后的普通对象数组（可直接存 JSON 并在查询时重新校验）。
 */
export function parseChartFilters(value: unknown, fields: FormField[]): DashboardChartFilter[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new ApiError(400, '筛选条件格式错误');
  }
  const allFields = new Map(fields.map((field) => [field.name, field]));
  for (const raw of value) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const entry = raw as Record<string, unknown>;
      const fieldName = typeof entry.field === 'string' ? entry.field.trim() : '';
      const field = fieldName ? allFields.get(fieldName) : undefined;
      if (field?.hidden) {
        throw new ApiError(400, `筛选字段「${field.label}」已隐藏`);
      }
    }
  }
  const visibleFields = fields.filter((field) => !field.hidden);
  const normalized = normalizeRecordFilters(value, visibleFields);
  return normalized.map((filter) => ({
    field: filter.field.name,
    operator: filter.operator,
    value: filter.value,
  }));
}

const AGG_SQL: Record<Exclude<DashboardMetricAgg, 'count'>, string> = {
  sum: 'SUM',
  avg: 'AVG',
  max: 'MAX',
  min: 'MIN',
};

/**
 * 生成聚合查询 SQL（参数化）：
 * - 无维度：SELECT <agg> AS value FROM <table> WHERE is_deleted = 0 [AND 筛选...]（单值）；
 * - 有维度：SELECT <dim> AS dimension, <agg> AS value FROM <table> WHERE is_deleted = 0 [AND 筛选...]
 *   GROUP BY <dim> ORDER BY <dim> ASC LIMIT 1000。
 * 表名/列名来自已校验的表单元数据并加反引号；筛选值一律走占位符；软删记录（is_deleted = 1）排除。
 */
export function buildAggregateQuery(
  tableName: string,
  dimensionField: FormField | null,
  metric: DashboardChartMetric,
  filters: NormalizedRecordFilter[],
): { sql: string; params: unknown[] } {
  const table = quoteIdentifier(tableName);
  const filterSql = buildFilterClauses(filters);
  const where = filterSql.sql ? `is_deleted = 0 AND ${filterSql.sql}` : 'is_deleted = 0';
  const aggregate =
    metric.agg === 'count'
      ? 'COUNT(*)'
      : `${AGG_SQL[metric.agg]}(${quoteIdentifier(metric.field as string)})`;
  if (!dimensionField) {
    return {
      sql: `SELECT ${aggregate} AS value FROM ${table} WHERE ${where}`,
      params: filterSql.params,
    };
  }
  const dimensionColumn = quoteIdentifier(dimensionField.name);
  return {
    sql:
      `SELECT ${dimensionColumn} AS dimension, ${aggregate} AS value FROM ${table} WHERE ${where} ` +
      `GROUP BY ${dimensionColumn} ORDER BY ${dimensionColumn} ASC LIMIT ${DASHBOARD_GROUP_LIMIT}`,
    params: filterSql.params,
  };
}

/** 聚合结果值规范化：DECIMAL/COUNT 等数据库返回值统一转为 number；NULL（无记录时 sum/avg/max/min）保持 null */
export function normalizeAggregateValue(raw: unknown): number | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** 维度分组标签规范化：空值 (空)、日期 YYYY-MM-DD、日期时间、开关 是/否、数字去尾零、选项取选项文本 */
export function formatDimensionLabel(field: FormField, raw: unknown): string {
  if (raw === null || raw === undefined) {
    return '(空)';
  }
  switch (field.type) {
    case 'date':
      return formatDate(raw) ?? '(空)';
    case 'datetime':
      return formatDateTime(raw) ?? '(空)';
    case 'switch': {
      if (raw === true || raw === 1 || raw === '1' || raw === 'true') {
        return '是';
      }
      if (raw === false || raw === 0 || raw === '0' || raw === 'false') {
        return '否';
      }
      return String(raw);
    }
    case 'number': {
      const num = Number(raw);
      return Number.isFinite(num) ? String(num) : String(raw);
    }
    case 'radio':
    case 'select': {
      const text = String(raw);
      return field.options.find((option) => option.value === text)?.label ?? text;
    }
    default:
      return String(raw);
  }
}

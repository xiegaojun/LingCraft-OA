import { ApiError } from '../../../lib/api_response.ts';
import { isPlainObject } from '../../../lib/validation.ts';
import { assertSafeJsonValue } from '../../form/lib/chart.ts';
import { MERMAID_DIAGRAM_TYPES, MERMAID_THEMES } from '../../form/lib/mermaid.ts';
import {
  buildFilterClauses,
  normalizeRecordFilters,
  type FilterOperator,
  type NormalizedRecordFilter,
} from '../../form/lib/record-query.ts';
import { quoteIdentifier, type FormField } from '../../form/lib/schema.ts';
import { formatDate, formatDateTime } from '../../form/lib/time.ts';
import {
  parseCustomFields,
  parseCustomLimit,
  parseCustomSort,
  parseCustomVariables,
  type DashboardCustomSort,
} from './custom-chart.ts';

/**
 * 看板配置（GLOSSARY: 看板由图表组件组成的只读统计展示）。
 * 图表组件类型（#37 扩展，与 Form-Create Pro ECharts 10 种对齐并补充数据卡片与 Mermaid）：
 * - 聚合类（绑定表单 + 维度 + 指标 + 筛选）：metric 指标卡、bar 柱状图、line 折线图、pie 饼图、
 *   area 面积图、stripe 横向条形图、funnel 漏斗图、gauge 仪表盘（单值，无维度）、radar 雷达图、
 *   scatter 散点图（维度 + metric 为 Y + xMetric 为 X）；
 * - card 数据卡片：同一表单下最多 4 个指标，每个指标可独立配置聚合/可选维度/筛选；
 * - 静态类（不依赖表单聚合）：custom 自定义 ECharts option、mermaid Mermaid 源码（9 种图表种类）。
 * 维度/指标/筛选/第二指标字段一律按表单字段元数据白名单校验；聚合查询生成参数化 SQL（标识符加反引号、值走占位符）。
 */
export const DASHBOARD_CHART_TYPES = [
  'metric',
  'bar',
  'line',
  'pie',
  'area',
  'stripe',
  'funnel',
  'gauge',
  'radar',
  'scatter',
  'custom',
  'card',
  'mermaid',
] as const;
export type DashboardChartType = (typeof DASHBOARD_CHART_TYPES)[number];

export const DASHBOARD_CHART_TYPE_LABELS: Record<DashboardChartType, string> = {
  metric: '指标卡',
  bar: '柱状图',
  line: '折线图',
  pie: '饼图',
  area: '面积图',
  stripe: '横向条形图',
  funnel: '漏斗图',
  gauge: '仪表盘',
  radar: '雷达图',
  scatter: '散点图',
  custom: '自定义图表',
  card: '数据卡片',
  mermaid: 'Mermaid 图表',
};

/** 不依赖表单聚合的静态图表类型（源码/配置直接渲染） */
export const DASHBOARD_STATIC_CHART_TYPES = ['custom', 'mermaid'] as const;
/** 支持样式配置（图例/数值标签/平滑/环形）的 ECharts 数据驱动图表类型 */
export const DASHBOARD_STYLED_CHART_TYPES = [
  'bar',
  'line',
  'pie',
  'area',
  'stripe',
  'funnel',
  'gauge',
  'radar',
  'scatter',
] as const;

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

/** 数据卡片最多指标数 / 文案长度上限（与前端设计器一致） */
export const DASHBOARD_CARD_MAX_METRICS = 4;
const CARD_DESCRIPTION_MAX_LENGTH = 200;
const CARD_ICON_MAX_LENGTH = 64;
const CARD_UNIT_MAX_LENGTH = 16;
const CARD_METRIC_LABEL_MAX_LENGTH = 32;
const CUSTOM_OPTION_MAX_SIZE = 20_000;
const MERMAID_SOURCE_MAX_LENGTH = 20_000;
const MERMAID_CONFIG_MAX_SIZE = 4000;
const MERMAID_FORBIDDEN_CONFIG_KEYS = new Set(['securityLevel', 'startOnLoad', 'suppressErrorRendering', 'theme']);

export const DASHBOARD_STYLE_DEFAULTS: DashboardChartStyle = {
  showLegend: true,
  showLabel: false,
  smooth: true,
  doughnut: true,
};
export const DASHBOARD_GAUGE_DEFAULTS: DashboardGaugeConfig = { min: 0, max: 100 };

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

/** 图表样式配置（ECharts 数据驱动图表可选；缺省值见 DASHBOARD_STYLE_DEFAULTS） */
export interface DashboardChartStyle {
  showLegend: boolean;
  showLabel: boolean;
  smooth: boolean;
  doughnut: boolean;
}

/** 仪表盘范围（单值图表；max 必须大于 min） */
export interface DashboardGaugeConfig {
  min: number;
  max: number;
}

/** 雷达图指标上限（max 为 null 时由前端按数据最大值自适应） */
export interface DashboardRadarConfig {
  max: number | null;
}

/** 数据卡片单个指标配置：独立聚合/可选维度（分组返回 rows 用于趋势/对比）/筛选 */
export interface DashboardCardMetric {
  label: string;
  agg: DashboardMetricAgg;
  field: string | null;
  dimension: string | null;
  filters: DashboardChartFilter[];
}

/** 数据卡片配置：说明/图标/单位 + 1-4 个指标（同一数据源表单） */
export interface DashboardCardConfig {
  description: string;
  icon: string;
  unit: string;
  metrics: DashboardCardMetric[];
}

/**
 * 自定义图表配置（#65）：顶层 option 必填（原始 ECharts option JSON 对象）+ 可选 `variables`（变量区，占位符 `${变量名}`）；
 * 绑定单个数据源表单时可选 `fields`（数据源字段白名单，必填）+ `sort`（排序）+ `limit`（条数上限）。
 */
export interface DashboardCustomConfig {
  option: Record<string, unknown>;
  variables?: Record<string, unknown>;
  fields?: string[];
  sort?: DashboardCustomSort;
  limit?: number;
}

/** Mermaid 图表配置：9 种图表种类 + 源码 + 主题 + 初始化配置（安全关键键剔除） */
export interface DashboardMermaidConfig {
  diagramType: string;
  source: string;
  theme: string;
  config: Record<string, unknown>;
}

export interface DashboardChart {
  id: string;
  type: DashboardChartType;
  title: string;
  layout: DashboardChartLayout;
  /** 数据源表单 id；静态图表（custom / mermaid）为 null */
  formId: number | null;
  /** 维度字段（group by）；指标卡/仪表盘/卡片/静态图表为 null，其余数据驱动图表必填 */
  dimension: string | null;
  /** 指标；卡片/静态图表为 null */
  metric: DashboardChartMetric | null;
  filters: DashboardChartFilter[];
  /** 样式配置（仅 ECharts 数据驱动图表且入参提供时持久化） */
  style?: DashboardChartStyle;
  /** 仪表盘范围（仅 gauge） */
  gauge?: DashboardGaugeConfig;
  /** 雷达图上限（仅 radar） */
  radar?: DashboardRadarConfig;
  /** 散点图 X 轴第二指标（仅 scatter） */
  xMetric?: DashboardChartMetric;
  /** 数据卡片配置（仅 card） */
  card?: DashboardCardConfig;
  /** 自定义图表配置（仅 custom） */
  custom?: DashboardCustomConfig;
  /** Mermaid 图表配置（仅 mermaid） */
  mermaid?: DashboardMermaidConfig;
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
export function parseChartDimension(value: unknown, type: DashboardChartType, fields: FormField[]): string | null {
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
  if (field.type === 'subform') {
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
    metric.agg === 'count' ? 'COUNT(*)' : `${AGG_SQL[metric.agg]}(${quoteIdentifier(metric.field as string)})`;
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

/** 自定义图表数据源筛选匹配总数（软删记录排除）：SELECT COUNT(*) AS total FROM <table> WHERE is_deleted = 0 [AND 筛选...] */
export function buildCustomCountQuery(
  tableName: string,
  filters: NormalizedRecordFilter[],
): { sql: string; params: unknown[] } {
  const table = quoteIdentifier(tableName);
  const filterSql = buildFilterClauses(filters);
  const where = filterSql.sql ? `is_deleted = 0 AND ${filterSql.sql}` : 'is_deleted = 0';
  return { sql: `SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`, params: filterSql.params };
}

/**
 * 自定义图表原始行查询（参数化）：仅取已校验白名单字段（列名来自表单元数据并加反引号），
 * 软删记录排除；可选排序（排序字段须在白名单内，同值按 id 升序稳定）与条数上限（占位符绑定）；
 * 未配置排序时按 id 升序。
 */
export function buildCustomRowsQuery(
  tableName: string,
  fields: FormField[],
  filters: NormalizedRecordFilter[],
  sort: DashboardCustomSort | undefined,
  limit: number,
): { sql: string; params: unknown[] } {
  const table = quoteIdentifier(tableName);
  const filterSql = buildFilterClauses(filters);
  const where = filterSql.sql ? `is_deleted = 0 AND ${filterSql.sql}` : 'is_deleted = 0';
  const columns = fields.map((field) => quoteIdentifier(field.name)).join(', ');
  const idColumn = quoteIdentifier('id');
  const orderSql = sort
    ? `ORDER BY ${quoteIdentifier(sort.field)} ${sort.order === 'desc' ? 'DESC' : 'ASC'}, ${idColumn} ASC`
    : `ORDER BY ${idColumn} ASC`;
  return {
    sql: `SELECT ${columns} FROM ${table} WHERE ${where} ${orderSql} LIMIT ?`,
    params: [...filterSql.params, limit],
  };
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

/** 图表样式配置：可选；缺省返回 undefined（旧图表不写入 style 字段），提供时按布尔白名单严格校验并补齐默认值 */
export function parseChartStyle(value: unknown): DashboardChartStyle | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isPlainObject(value)) {
    throw new ApiError(400, '图表样式配置错误');
  }
  const style: DashboardChartStyle = { ...DASHBOARD_STYLE_DEFAULTS };
  for (const key of ['showLegend', 'showLabel', 'smooth', 'doughnut'] as const) {
    const raw = value[key];
    if (raw === undefined || raw === null) {
      continue;
    }
    if (typeof raw !== 'boolean') {
      throw new ApiError(400, `图表样式项「${key}」必须是布尔值`);
    }
    style[key] = raw;
  }
  return style;
}

function parseGaugeBound(raw: unknown, fallback: number, message: string): number {
  if (raw === undefined || raw === null) {
    return fallback;
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new ApiError(400, message);
  }
  return raw;
}

/** 仪表盘范围配置：缺省 { min: 0, max: 100 }；min/max 必须为有限数字且 max > min */
export function parseGaugeConfig(value: unknown): DashboardGaugeConfig {
  if (value === undefined || value === null) {
    return { ...DASHBOARD_GAUGE_DEFAULTS };
  }
  if (!isPlainObject(value)) {
    throw new ApiError(400, '仪表盘配置错误');
  }
  const min = parseGaugeBound(value.min, DASHBOARD_GAUGE_DEFAULTS.min, '仪表盘最小值必须是数字');
  const max = parseGaugeBound(value.max, DASHBOARD_GAUGE_DEFAULTS.max, '仪表盘最大值必须是数字');
  if (max <= min) {
    throw new ApiError(400, '仪表盘最大值必须大于最小值');
  }
  return { min, max };
}

/** 雷达图配置：max 可选（null 为前端自适应），提供时须为正数 */
export function parseRadarConfig(value: unknown): DashboardRadarConfig {
  if (value === undefined || value === null) {
    return { max: null };
  }
  if (!isPlainObject(value)) {
    throw new ApiError(400, '雷达图配置错误');
  }
  const raw = value.max;
  if (raw === undefined || raw === null) {
    return { max: null };
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new ApiError(400, '雷达图最大值必须是正数');
  }
  return { max: raw };
}

function parseCardText(raw: unknown, label: string, maxLength: number): string {
  if (raw === undefined || raw === null) {
    return '';
  }
  if (typeof raw !== 'string') {
    throw new ApiError(400, `${label}必须是字符串`);
  }
  const text = raw.trim();
  if (text.length > maxLength) {
    throw new ApiError(400, `${label}不能超过 ${maxLength} 个字符`);
  }
  return text;
}

/**
 * 数据卡片配置：description/icon/unit 可选（去首尾空白，长度上限）；
 * metrics 1-4 项，每项 label 可选、agg/field 与看板指标同规则、dimension 可选（空为单值，非空按维度分组）、filters 与看板筛选同规则。
 */
export function parseCardConfig(value: unknown, fields: FormField[]): DashboardCardConfig {
  if (!isPlainObject(value)) {
    throw new ApiError(400, '请配置数据卡片指标');
  }
  const rawMetrics = value.metrics;
  if (rawMetrics === undefined || rawMetrics === null) {
    throw new ApiError(400, '请配置数据卡片指标');
  }
  if (!Array.isArray(rawMetrics)) {
    throw new ApiError(400, '数据卡片指标格式错误');
  }
  if (rawMetrics.length === 0) {
    throw new ApiError(400, '请配置数据卡片指标');
  }
  if (rawMetrics.length > DASHBOARD_CARD_MAX_METRICS) {
    throw new ApiError(400, `数据卡片最多配置 ${DASHBOARD_CARD_MAX_METRICS} 个指标`);
  }
  const description = parseCardText(value.description, '卡片说明', CARD_DESCRIPTION_MAX_LENGTH);
  const icon = parseCardText(value.icon, '卡片图标', CARD_ICON_MAX_LENGTH);
  const unit = parseCardText(value.unit, '卡片单位', CARD_UNIT_MAX_LENGTH);
  const metrics: DashboardCardMetric[] = rawMetrics.map((raw) => {
    if (!isPlainObject(raw)) {
      throw new ApiError(400, '数据卡片指标格式错误');
    }
    const label = parseCardText(raw.label, '指标名称', CARD_METRIC_LABEL_MAX_LENGTH);
    const metric = parseChartMetric(raw, fields);
    const dimensionRaw = typeof raw.dimension === 'string' ? raw.dimension.trim() : '';
    const dimension = dimensionRaw ? parseChartDimension(raw.dimension, 'bar', fields) : null;
    const filters = parseChartFilters(raw.filters, fields);
    return { label, agg: metric.agg, field: metric.field, dimension, filters };
  });
  return { description, icon, unit, metrics };
}

/**
 * 自定义图表配置：option 必须为非空 JSON 对象（安全 JSON 校验 + 20KB 上限）；
 * 绑定数据源表单时校验 `fields`（可多选字段白名单，必填）、可选 `sort`（字段须在白名单内、asc|desc）与
 * `limit`（1-1000 整数，缺省 1000）；未绑定数据源表单时不得配置 fields/sort/limit。
 * `variables` 变量区在 custom-chart 表达式校验中处理（白名单函数与字段校验）。
 */
export function parseCustomConfig(value: unknown, fields: FormField[] | null): DashboardCustomConfig {
  if (!isPlainObject(value)) {
    throw new ApiError(400, '请配置自定义图表 option');
  }
  const option = value.option;
  if (option === undefined || option === null) {
    throw new ApiError(400, '请配置自定义图表 option');
  }
  if (!isPlainObject(option)) {
    throw new ApiError(400, '自定义图表 option 必须是 JSON 对象');
  }
  if (Object.keys(option).length === 0) {
    throw new ApiError(400, '自定义图表 option 不能为空');
  }
  assertSafeJsonValue(option, '自定义图表');
  const serialized = JSON.stringify(option);
  if (serialized.length > CUSTOM_OPTION_MAX_SIZE) {
    throw new ApiError(400, `自定义图表 option 不能超过 ${CUSTOM_OPTION_MAX_SIZE} 个字符`);
  }
  const parsedOption = JSON.parse(serialized) as Record<string, unknown>;
  const hasSourceFields =
    value.fields !== undefined && value.fields !== null && !(Array.isArray(value.fields) && value.fields.length === 0);
  const hasSort = value.sort !== undefined && value.sort !== null;
  const hasLimit = value.limit !== undefined && value.limit !== null && value.limit !== '';
  if (!fields) {
    if (hasSourceFields || hasSort || hasLimit) {
      throw new ApiError(400, '「自定义图表」请先选择数据源表单');
    }
    const variables = parseCustomVariables(value.variables, parsedOption, []);
    return { option: parsedOption, ...(variables ? { variables } : {}) };
  }
  const selectedFields = parseCustomFields(value.fields, fields);
  const sort = parseCustomSort(value.sort, selectedFields);
  const limit = parseCustomLimit(value.limit);
  const variables = parseCustomVariables(value.variables, parsedOption, selectedFields);
  return {
    option: parsedOption,
    ...(variables ? { variables } : {}),
    fields: selectedFields,
    ...(sort ? { sort } : {}),
    limit,
  };
}

/**
 * Mermaid 图表配置：9 种图表种类白名单 + 源码（非空、去首尾空白、≤20000 字符）+ 主题白名单（缺省 auto）
 * + 初始化配置（JSON 对象、≤4000 字符，安全关键键 securityLevel/startOnLoad/suppressErrorRendering/theme 剔除）。
 * 源码语法错误由前端渲染器显示错误态，不在服务端解析。
 */
export function parseMermaidConfig(value: unknown): DashboardMermaidConfig {
  if (!isPlainObject(value)) {
    throw new ApiError(400, '请配置 Mermaid 图表');
  }
  const rawType = value.diagramType;
  if (rawType === undefined || rawType === null || rawType === '') {
    throw new ApiError(400, '请选择 Mermaid 图表类型');
  }
  if (typeof rawType !== 'string' || !(MERMAID_DIAGRAM_TYPES as readonly string[]).includes(rawType)) {
    throw new ApiError(400, `不支持的 Mermaid 图表类型「${String(rawType)}」`);
  }
  if (value.source === undefined || value.source === null) {
    throw new ApiError(400, 'Mermaid 图表的源码不能为空');
  }
  if (typeof value.source !== 'string') {
    throw new ApiError(400, 'Mermaid 图表的源码必须为字符串');
  }
  const source = value.source.trim();
  if (!source) {
    throw new ApiError(400, 'Mermaid 图表的源码不能为空');
  }
  if (source.length > MERMAID_SOURCE_MAX_LENGTH) {
    throw new ApiError(400, `Mermaid 图表的源码不能超过 ${MERMAID_SOURCE_MAX_LENGTH} 个字符`);
  }
  let config: Record<string, unknown> = {};
  if (value.config !== undefined && value.config !== null) {
    if (!isPlainObject(value.config)) {
      throw new ApiError(400, 'Mermaid 图表的配置必须为 JSON 对象');
    }
    assertSafeJsonValue(value.config, 'Mermaid 图表');
    const serialized = JSON.stringify(value.config);
    if (serialized.length > MERMAID_CONFIG_MAX_SIZE) {
      throw new ApiError(400, `Mermaid 图表的配置不能超过 ${MERMAID_CONFIG_MAX_SIZE} 个字符`);
    }
    const parsed = JSON.parse(serialized) as Record<string, unknown>;
    for (const key of Object.keys(parsed)) {
      if (MERMAID_FORBIDDEN_CONFIG_KEYS.has(key)) {
        delete parsed[key];
      }
    }
    config = parsed;
  }
  let theme = 'auto';
  if (value.theme !== undefined && value.theme !== null && value.theme !== '') {
    if (typeof value.theme !== 'string' || !(MERMAID_THEMES as readonly string[]).includes(value.theme)) {
      throw new ApiError(400, `不支持的 Mermaid 主题「${String(value.theme)}」`);
    }
    theme = value.theme;
  }
  return { diagramType: rawType, source, theme, config };
}

/** 卡片/Mermaid 不接受顶层聚合字段（维度/指标/筛选）；Mermaid 也不接受数据源表单 */
function rejectTopLevelAggregation(
  item: Record<string, unknown>,
  type: DashboardChartType,
  rejectFormId: boolean,
): void {
  const label = DASHBOARD_CHART_TYPE_LABELS[type];
  if (rejectFormId && item.formId !== undefined && item.formId !== null && item.formId !== '') {
    throw new ApiError(400, `「${label}」不支持数据源表单`);
  }
  const dimension = item.dimension;
  const hasDimension =
    typeof dimension === 'string' ? dimension.trim() !== '' : dimension !== undefined && dimension !== null;
  if (hasDimension) {
    throw new ApiError(400, `「${label}」不支持维度字段`);
  }
  if (item.metric !== undefined && item.metric !== null) {
    throw new ApiError(400, `「${label}」不支持指标配置`);
  }
  const filters = item.filters;
  if (filters !== undefined && filters !== null && (!Array.isArray(filters) || filters.length > 0)) {
    throw new ApiError(400, `「${label}」不支持筛选条件`);
  }
}

export type ParsedChartDataConfig = Omit<DashboardChart, 'id' | 'type' | 'title' | 'layout' | 'formId'>;

/**
 * 按图表类型校验并规范化聚合/样式/专属配置（保存、预览与查询三处共用同一白名单）。
 * fields 为数据源表单字段元数据；Mermaid 传 null；自定义图表未绑定数据源表单时也传 null。
 * 自定义图表（#65）：不支持维度/指标，可选绑定单个数据源表单（formId + filters 顶层字段），
 * 专属配置 custom 内校验 fields（数据源字段白名单）/sort/limit 与 variables。
 */
export function parseChartConfigByType(
  item: Record<string, unknown>,
  type: DashboardChartType,
  fields: FormField[] | null,
): ParsedChartDataConfig {
  if (type === 'custom') {
    const dimension = item.dimension;
    const hasDimension =
      typeof dimension === 'string' ? dimension.trim() !== '' : dimension !== undefined && dimension !== null;
    if (hasDimension) {
      throw new ApiError(400, '「自定义图表」不支持维度字段');
    }
    if (item.metric !== undefined && item.metric !== null) {
      throw new ApiError(400, '「自定义图表」不支持指标配置');
    }
    const rawFilters = item.filters;
    const hasFilters =
      rawFilters !== undefined &&
      rawFilters !== null &&
      !(Array.isArray(rawFilters) && rawFilters.length === 0);
    let filters: DashboardChartFilter[] = [];
    if (!fields) {
      if (hasFilters) {
        throw new ApiError(400, '「自定义图表」配置筛选条件前请先选择数据源表单');
      }
    } else {
      filters = parseChartFilters(rawFilters, fields);
    }
    return { dimension: null, metric: null, filters, custom: parseCustomConfig(item.custom, fields) };
  }
  if (type === 'mermaid') {
    rejectTopLevelAggregation(item, type, true);
    return { dimension: null, metric: null, filters: [], mermaid: parseMermaidConfig(item.mermaid) };
  }
  if (!fields) {
    throw new ApiError(400, '图表数据源表单不存在');
  }
  if (type === 'card') {
    rejectTopLevelAggregation(item, type, false);
    return {
      dimension: null,
      metric: null,
      filters: [],
      card: parseCardConfig(item.card, fields),
    };
  }
  if (type === 'gauge') {
    const dimensionRaw = item.dimension;
    if (typeof dimensionRaw === 'string' && dimensionRaw.trim() !== '') {
      throw new ApiError(400, '「仪表盘」不支持维度字段');
    }
    const metric = parseChartMetric(item.metric, fields);
    const filters = parseChartFilters(item.filters, fields);
    const style = parseChartStyle(item.style);
    const gauge = parseGaugeConfig(item.gauge);
    return {
      dimension: null,
      metric,
      filters,
      gauge,
      ...(style ? { style } : {}),
    };
  }
  const dimension = parseChartDimension(item.dimension, type, fields);
  const metric = parseChartMetric(item.metric, fields);
  const filters = parseChartFilters(item.filters, fields);
  const base: ParsedChartDataConfig = { dimension, metric, filters };
  if (type === 'metric') {
    return base;
  }
  const style = parseChartStyle(item.style);
  if (style) {
    base.style = style;
  }
  if (type === 'radar') {
    base.radar = parseRadarConfig(item.radar);
  }
  if (type === 'scatter') {
    if (item.xMetric === undefined || item.xMetric === null) {
      throw new ApiError(400, '「散点图」需要配置第二个指标');
    }
    base.xMetric = parseChartMetric(item.xMetric, fields);
  }
  return base;
}

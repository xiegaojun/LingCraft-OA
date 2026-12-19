import { ApiError } from '../../../lib/api_response.ts';

/** 表单图表组件类型白名单（ECharts 10 种，与 web/src/utils/chart-options.ts 保持一致） */
export const CHART_TYPES = [
  'line',
  'area',
  'bar',
  'stripe',
  'pie',
  'funnel',
  'gauge',
  'radar',
  'scatter',
  'custom',
] as const;
export type FormChartType = (typeof CHART_TYPES)[number];

/** 图表布局节点（展示类组件：不建业务列、不入记录入参；data 为规范化后的静态数据配置） */
export interface FormChartLayoutNode {
  type: 'chart';
  chartType: FormChartType;
  /** 图表卡片标题（空串不显示标题区） */
  title: string;
  /** 图表高度（px，120-800） */
  height: number;
  showLegend: boolean;
  showLabel: boolean;
  /** 折线/面积是否平滑曲线 */
  smooth: boolean;
  /** 饼图是否环形（doughnut） */
  doughnut: boolean;
  /** 规范化后的静态数据配置（结构随 chartType 不同，见 README「图表组件」） */
  data: Record<string, unknown>;
}

const CHART_TITLE_MAX_LENGTH = 64;
const CHART_NAME_MAX_LENGTH = 64;
const CHART_MIN_HEIGHT = 120;
const CHART_MAX_HEIGHT = 800;
const CHART_DEFAULT_HEIGHT = 300;
const CHART_MAX_POINTS = 200;
const CHART_MAX_SERIES = 10;
const CHART_MAX_ITEMS = 200;
const CHART_MAX_INDICATORS = 20;
const CHART_MAX_SCATTER_POINTS = 500;
const CHART_MAX_CUSTOM_OPTION_SIZE = 20_000;
const CHART_MAX_JSON_DEPTH = 6;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 递归校验自定义 JSON（只允许普通对象/数组/标量，限制层级与禁用原型污染键） */
export function assertSafeJsonValue(value: unknown, subject: string, depth = 0): void {
  if (depth > CHART_MAX_JSON_DEPTH) {
    throw new ApiError(400, `${subject}的配置嵌套层级不能超过 ${CHART_MAX_JSON_DEPTH} 层`);
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new ApiError(400, `${subject}的配置包含非法数字`);
  }
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertSafeJsonValue(item, subject, depth + 1);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_JSON_KEYS.has(key)) {
        throw new ApiError(400, `${subject}的配置包含不允许的属性「${key}」`);
      }
      assertSafeJsonValue(entry, subject, depth + 1);
    }
    return;
  }
  throw new ApiError(400, `${subject}的配置包含不支持的值类型`);
}

function readChartName(raw: unknown, subject: string, fallback: string, label: string): string {
  if (raw === undefined || raw === null) {
    return fallback;
  }
  if (typeof raw !== 'string') {
    throw new ApiError(400, `${subject}的${label}必须为字符串`);
  }
  const name = raw.trim();
  if (name.length > CHART_NAME_MAX_LENGTH) {
    throw new ApiError(400, `${subject}的${label}不能超过 ${CHART_NAME_MAX_LENGTH} 个字符`);
  }
  return name || fallback;
}

function normalizeCategories(raw: unknown, subject: string): string[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new ApiError(400, `${subject}的 categories 必须为数组`);
  }
  if (raw.length > CHART_MAX_POINTS) {
    throw new ApiError(400, `${subject}的 categories 不能超过 ${CHART_MAX_POINTS} 项`);
  }
  return raw.map((item, index) => {
    if (typeof item !== 'string' && !(typeof item === 'number' && Number.isFinite(item))) {
      throw new ApiError(400, `${subject}的 categories 第 ${index + 1} 项必须为字符串`);
    }
    const text = String(item).trim();
    if (!text) {
      throw new ApiError(400, `${subject}的 categories 第 ${index + 1} 项不能为空`);
    }
    if (text.length > CHART_NAME_MAX_LENGTH) {
      throw new ApiError(400, `${subject}的 categories 第 ${index + 1} 项不能超过 ${CHART_NAME_MAX_LENGTH} 个字符`);
    }
    return text;
  });
}

/** 数值系列（line/area/bar/stripe/radar 共用）：name 缺省为「系列N」，data 必须为有限数字数组 */
function normalizeNumberSeries(raw: unknown, subject: string): Array<{ name: string; data: number[] }> {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new ApiError(400, `${subject}的 series 必须为数组`);
  }
  if (raw.length > CHART_MAX_SERIES) {
    throw new ApiError(400, `${subject}的 series 不能超过 ${CHART_MAX_SERIES} 个`);
  }
  return raw.map((item, index) => {
    const position = index + 1;
    if (!isPlainObject(item)) {
      throw new ApiError(400, `${subject}的第 ${position} 个系列配置格式错误`);
    }
    const name = readChartName(item.name, subject, `系列${position}`, `第 ${position} 个系列名称`);
    if (!Array.isArray(item.data)) {
      throw new ApiError(400, `${subject}的第 ${position} 个系列 data 必须为数组`);
    }
    if (item.data.length > CHART_MAX_POINTS) {
      throw new ApiError(400, `${subject}的第 ${position} 个系列 data 不能超过 ${CHART_MAX_POINTS} 项`);
    }
    const data = item.data.map((value, valueIndex) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new ApiError(400, `${subject}的第 ${position} 个系列 data 第 ${valueIndex + 1} 项必须为数字`);
      }
      return value;
    });
    return { name, data };
  });
}

function normalizeItems(raw: unknown, subject: string): Array<{ name: string; value: number }> {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new ApiError(400, `${subject}的 items 必须为数组`);
  }
  if (raw.length > CHART_MAX_ITEMS) {
    throw new ApiError(400, `${subject}的 items 不能超过 ${CHART_MAX_ITEMS} 项`);
  }
  return raw.map((item, index) => {
    const position = index + 1;
    if (!isPlainObject(item)) {
      throw new ApiError(400, `${subject}的第 ${position} 项配置格式错误`);
    }
    const name = readChartName(item.name, subject, `项${position}`, `第 ${position} 项名称`);
    const value = item.value;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ApiError(400, `${subject}的第 ${position} 项 value 必须为数字`);
    }
    return { name, value };
  });
}

function normalizeGaugeData(input: Record<string, unknown>, subject: string): Record<string, unknown> {
  let value: number | null = null;
  if (input.value !== undefined && input.value !== null) {
    if (typeof input.value !== 'number' || !Number.isFinite(input.value)) {
      throw new ApiError(400, `${subject}的 value 必须为数字`);
    }
    value = input.value;
  }
  const name = readChartName(input.name, subject, '', '名称');
  let max = 100;
  if (input.max !== undefined && input.max !== null) {
    if (typeof input.max !== 'number' || !Number.isFinite(input.max) || input.max <= 0) {
      throw new ApiError(400, `${subject}的 max 必须为正数`);
    }
    max = input.max;
  }
  return { value, name, max };
}

function normalizeRadarData(input: Record<string, unknown>, subject: string): Record<string, unknown> {
  const rawIndicators = input.indicators;
  let indicators: Array<{ name: string; max: number }> = [];
  if (rawIndicators !== undefined && rawIndicators !== null) {
    if (!Array.isArray(rawIndicators)) {
      throw new ApiError(400, `${subject}的 indicators 必须为数组`);
    }
    if (rawIndicators.length > CHART_MAX_INDICATORS) {
      throw new ApiError(400, `${subject}的 indicators 不能超过 ${CHART_MAX_INDICATORS} 项`);
    }
    indicators = rawIndicators.map((item, index) => {
      const position = index + 1;
      if (!isPlainObject(item)) {
        throw new ApiError(400, `${subject}的第 ${position} 个指标配置格式错误`);
      }
      const name = readChartName(item.name, subject, `指标${position}`, `第 ${position} 个指标名称`);
      let max = 100;
      if (item.max !== undefined && item.max !== null) {
        if (typeof item.max !== 'number' || !Number.isFinite(item.max) || item.max <= 0) {
          throw new ApiError(400, `${subject}的第 ${position} 个指标 max 必须为正数`);
        }
        max = item.max;
      }
      return { name, max };
    });
  }
  const series = normalizeNumberSeries(input.series, subject);
  return { indicators, series };
}

function normalizeScatterData(input: Record<string, unknown>, subject: string): Record<string, unknown> {
  const rawSeries = input.series;
  if (rawSeries === undefined || rawSeries === null) {
    return { series: [] };
  }
  if (!Array.isArray(rawSeries)) {
    throw new ApiError(400, `${subject}的 series 必须为数组`);
  }
  if (rawSeries.length > CHART_MAX_SERIES) {
    throw new ApiError(400, `${subject}的 series 不能超过 ${CHART_MAX_SERIES} 个`);
  }
  const series = rawSeries.map((item, index) => {
    const position = index + 1;
    if (!isPlainObject(item)) {
      throw new ApiError(400, `${subject}的第 ${position} 个系列配置格式错误`);
    }
    const name = readChartName(item.name, subject, `系列${position}`, `第 ${position} 个系列名称`);
    if (!Array.isArray(item.data)) {
      throw new ApiError(400, `${subject}的第 ${position} 个系列 data 必须为数组`);
    }
    if (item.data.length > CHART_MAX_SCATTER_POINTS) {
      throw new ApiError(400, `${subject}的第 ${position} 个系列 data 不能超过 ${CHART_MAX_SCATTER_POINTS} 项`);
    }
    const data = item.data.map((point, pointIndex) => {
      if (
        !Array.isArray(point) ||
        point.length < 2 ||
        typeof point[0] !== 'number' ||
        typeof point[1] !== 'number' ||
        !Number.isFinite(point[0]) ||
        !Number.isFinite(point[1])
      ) {
        throw new ApiError(
          400,
          `${subject}的第 ${position} 个系列 data 第 ${pointIndex + 1} 项必须为 [x, y] 数字坐标`,
        );
      }
      return [point[0], point[1]];
    });
    return { name, data };
  });
  return { series };
}

function normalizeCustomData(input: Record<string, unknown>, subject: string): Record<string, unknown> {
  const option = input.option;
  if (!isPlainObject(option)) {
    throw new ApiError(400, `${subject}缺少自定义图表 option 配置（需为 JSON 对象）`);
  }
  assertSafeJsonValue(option, subject);
  let serialized: string;
  try {
    serialized = JSON.stringify(option);
  } catch {
    throw new ApiError(400, `${subject}的自定义图表 option 无法序列化`);
  }
  if (serialized.length > CHART_MAX_CUSTOM_OPTION_SIZE) {
    throw new ApiError(400, `${subject}的自定义图表 option 不能超过 ${CHART_MAX_CUSTOM_OPTION_SIZE} 个字符`);
  }
  return { option };
}

/** 按图表类型规范化静态数据配置（与前端 chart-config.ts 保持一致） */
export function normalizeChartData(
  chartType: FormChartType,
  input: Record<string, unknown>,
  subject: string,
): Record<string, unknown> {
  switch (chartType) {
    case 'line':
    case 'area':
    case 'bar':
    case 'stripe':
      return {
        categories: normalizeCategories(input.categories, subject),
        series: normalizeNumberSeries(input.series, subject),
      };
    case 'pie':
    case 'funnel':
      return { items: normalizeItems(input.items, subject) };
    case 'gauge':
      return normalizeGaugeData(input, subject);
    case 'radar':
      return normalizeRadarData(input, subject);
    case 'scatter':
      return normalizeScatterData(input, subject);
    case 'custom':
      return normalizeCustomData(input, subject);
  }
}

function normalizeBooleanField(raw: unknown, fallback: boolean, subject: string, label: string): boolean {
  if (raw === undefined || raw === null) {
    return fallback;
  }
  if (typeof raw !== 'boolean') {
    throw new ApiError(400, `${subject}的${label}配置必须为布尔值`);
  }
  return raw;
}

/** 图表布局节点规范化：chartType 白名单、标题/高度/开关默认值、按类型校验并规范化 data */
export function normalizeChartNode(input: Record<string, unknown>): FormChartLayoutNode {
  const rawType = input.chartType;
  if (typeof rawType !== 'string' || !(CHART_TYPES as readonly string[]).includes(rawType)) {
    throw new ApiError(400, `不支持的图表类型「${String(rawType ?? '')}」`);
  }
  const chartType = rawType as FormChartType;

  let title = '';
  if (input.title !== undefined && input.title !== null) {
    if (typeof input.title !== 'string') {
      throw new ApiError(400, '图表的标题必须是字符串');
    }
    title = input.title.trim();
    if (title.length > CHART_TITLE_MAX_LENGTH) {
      throw new ApiError(400, `图表的标题不能超过 ${CHART_TITLE_MAX_LENGTH} 个字符`);
    }
  }
  const subject = title ? `图表「${title}」` : '图表';

  let height = CHART_DEFAULT_HEIGHT;
  if (input.height !== undefined && input.height !== null) {
    if (
      typeof input.height !== 'number' ||
      !Number.isInteger(input.height) ||
      input.height < CHART_MIN_HEIGHT ||
      input.height > CHART_MAX_HEIGHT
    ) {
      throw new ApiError(400, `${subject}的高度必须为 ${CHART_MIN_HEIGHT}-${CHART_MAX_HEIGHT} 的整数`);
    }
    height = input.height;
  }

  const showLegend = normalizeBooleanField(input.showLegend, true, subject, '图例');
  const showLabel = normalizeBooleanField(input.showLabel, false, subject, '标签');
  const smooth = normalizeBooleanField(input.smooth, true, subject, '平滑');
  const doughnut = normalizeBooleanField(input.doughnut, false, subject, '环形');

  if (!isPlainObject(input.data)) {
    throw new ApiError(400, `${subject}缺少数据配置（data 需为 JSON 对象）`);
  }
  const data = normalizeChartData(chartType, input.data, subject);

  return {
    type: 'chart',
    chartType,
    title,
    height,
    showLegend,
    showLabel,
    smooth,
    doughnut,
    data,
  };
}

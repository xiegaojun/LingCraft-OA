import { CHART_TYPE_LABELS, CHART_TYPES, type ChartType } from '@/utils/chart-options';
import {
  MERMAID_DIAGRAM_LABELS,
  MERMAID_DIAGRAM_TYPES,
  MERMAID_THEMES,
  type MermaidDiagramType,
  type MermaidTheme,
} from '@/utils/mermaid-adapter';

export { CHART_TYPE_LABELS, CHART_TYPES, MERMAID_DIAGRAM_LABELS, MERMAID_DIAGRAM_TYPES, MERMAID_THEMES };
export type { ChartType, MermaidDiagramType, MermaidTheme };

/** 图表类型 → 设计器拖拽规则名（与 form-schema 的 CHART_TAG_TYPES 对齐） */
export const CHART_COMPONENT_NAMES: Record<ChartType, string> = {
  line: 'lcLineChart',
  area: 'lcAreaChart',
  bar: 'lcBarChart',
  stripe: 'lcStripeChart',
  pie: 'lcPieChart',
  funnel: 'lcFunnelChart',
  gauge: 'lcGaugeChart',
  radar: 'lcRadarChart',
  scatter: 'lcScatterChart',
  custom: 'lcCustomChart',
};

/**
 * 图表组件配置默认值与前端校验（与后端 server/app/module/form/lib/chart.ts 规则保持一致）：
 * - 设计器拖入时使用 DEFAULT_CHART_DATA 作为默认图表数据 JSON；
 * - normalizeDesignerRules 保存/导入时按同一结构校验并规范化布局节点 chart.data；
 * - 后端保存时再次校验（防绕过）。
 */

export const DEFAULT_CHART_DATA: Record<ChartType, string> = {
  line: JSON.stringify({
    categories: ['周一', '周二', '周三', '周四', '周五'],
    series: [{ name: '访问量', data: [120, 200, 150, 80, 170] }],
  }),
  area: JSON.stringify({
    categories: ['一月', '二月', '三月', '四月', '五月'],
    series: [{ name: '销售额', data: [820, 932, 901, 934, 1290] }],
  }),
  bar: JSON.stringify({
    categories: ['一季度', '二季度', '三季度', '四季度'],
    series: [{ name: '销量', data: [320, 468, 392, 510] }],
  }),
  stripe: JSON.stringify({
    categories: ['甲部门', '乙部门', '丙部门', '丁部门'],
    series: [{ name: '完成量', data: [42, 68, 55, 80] }],
  }),
  pie: JSON.stringify({
    items: [
      { name: '搜索引擎', value: 1048 },
      { name: '直接访问', value: 735 },
      { name: '邮件营销', value: 580 },
      { name: '其他', value: 484 },
    ],
  }),
  funnel: JSON.stringify({
    items: [
      { name: '访问', value: 100 },
      { name: '咨询', value: 60 },
      { name: '下单', value: 30 },
      { name: '支付', value: 20 },
    ],
  }),
  gauge: JSON.stringify({ value: 72, name: '完成率', max: 100 }),
  radar: JSON.stringify({
    indicators: [
      { name: '质量', max: 100 },
      { name: '效率', max: 100 },
      { name: '成本', max: 100 },
      { name: '服务', max: 100 },
    ],
    series: [{ name: '本季度', data: [85, 90, 75, 88] }],
  }),
  scatter: JSON.stringify({
    series: [
      {
        name: '样本',
        data: [
          [10, 25],
          [20, 42],
          [30, 18],
          [40, 55],
          [50, 36],
        ],
      },
    ],
  }),
  custom: JSON.stringify({
    option: {
      tooltip: { trigger: 'axis' },
      xAxis: { type: 'category', data: ['A', 'B', 'C'] },
      yAxis: { type: 'value' },
      series: [{ type: 'bar', data: [5, 20, 36] }],
    },
  }),
};

const CHART_TITLE_MAX_LENGTH = 64;
const CHART_NAME_MAX_LENGTH = 64;
const CHART_MIN_HEIGHT = 120;
const CHART_MAX_HEIGHT = 800;
export const CHART_DEFAULT_HEIGHT = 300;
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

function assertSafeJson(value: unknown, subject: string, depth = 0): void {
  if (depth > CHART_MAX_JSON_DEPTH) {
    throw new Error(`${subject}嵌套层级不能超过 ${CHART_MAX_JSON_DEPTH} 层`);
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`${subject}包含非法数字`);
  }
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertSafeJson(item, subject, depth + 1);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_JSON_KEYS.has(key)) {
        throw new Error(`${subject}包含不允许的属性「${key}」`);
      }
      assertSafeJson(entry, subject, depth + 1);
    }
    return;
  }
  throw new Error(`${subject}包含不支持的值类型`);
}

function readName(raw: unknown, subject: string, fallback: string, label: string): string {
  if (raw === undefined || raw === null) {
    return fallback;
  }
  if (typeof raw !== 'string') {
    throw new Error(`${subject}的${label}必须为字符串`);
  }
  const name = raw.trim();
  if (name.length > CHART_NAME_MAX_LENGTH) {
    throw new Error(`${subject}的${label}不能超过 ${CHART_NAME_MAX_LENGTH} 个字符`);
  }
  return name || fallback;
}

function normalizeCategories(raw: unknown, subject: string): string[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new Error(`${subject}的 categories 必须为数组`);
  }
  if (raw.length > CHART_MAX_POINTS) {
    throw new Error(`${subject}的 categories 不能超过 ${CHART_MAX_POINTS} 项`);
  }
  return raw.map((item, index) => {
    if (typeof item !== 'string' && !(typeof item === 'number' && Number.isFinite(item))) {
      throw new Error(`${subject}的 categories 第 ${index + 1} 项必须为字符串`);
    }
    const text = String(item).trim();
    if (!text) {
      throw new Error(`${subject}的 categories 第 ${index + 1} 项不能为空`);
    }
    if (text.length > CHART_NAME_MAX_LENGTH) {
      throw new Error(`${subject}的 categories 第 ${index + 1} 项不能超过 ${CHART_NAME_MAX_LENGTH} 个字符`);
    }
    return text;
  });
}

function normalizeNumberSeries(raw: unknown, subject: string): Array<{ name: string; data: number[] }> {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new Error(`${subject}的 series 必须为数组`);
  }
  if (raw.length > CHART_MAX_SERIES) {
    throw new Error(`${subject}的 series 不能超过 ${CHART_MAX_SERIES} 个`);
  }
  return raw.map((item, index) => {
    const position = index + 1;
    if (!isPlainObject(item)) {
      throw new Error(`${subject}的第 ${position} 个系列配置格式错误`);
    }
    const name = readName(item.name, subject, `系列${position}`, `第 ${position} 个系列名称`);
    if (!Array.isArray(item.data)) {
      throw new Error(`${subject}的第 ${position} 个系列 data 必须为数组`);
    }
    if (item.data.length > CHART_MAX_POINTS) {
      throw new Error(`${subject}的第 ${position} 个系列 data 不能超过 ${CHART_MAX_POINTS} 项`);
    }
    const data = item.data.map((value, valueIndex) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`${subject}的第 ${position} 个系列 data 第 ${valueIndex + 1} 项必须为数字`);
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
    throw new Error(`${subject}的 items 必须为数组`);
  }
  if (raw.length > CHART_MAX_ITEMS) {
    throw new Error(`${subject}的 items 不能超过 ${CHART_MAX_ITEMS} 项`);
  }
  return raw.map((item, index) => {
    const position = index + 1;
    if (!isPlainObject(item)) {
      throw new Error(`${subject}的第 ${position} 项配置格式错误`);
    }
    const name = readName(item.name, subject, `项${position}`, `第 ${position} 项名称`);
    const value = item.value;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`${subject}的第 ${position} 项 value 必须为数字`);
    }
    return { name, value };
  });
}

function normalizeGaugeData(input: Record<string, unknown>, subject: string): Record<string, unknown> {
  let value: number | null = null;
  if (input.value !== undefined && input.value !== null) {
    if (typeof input.value !== 'number' || !Number.isFinite(input.value)) {
      throw new Error(`${subject}的 value 必须为数字`);
    }
    value = input.value;
  }
  const name = readName(input.name, subject, '', '名称');
  let max = 100;
  if (input.max !== undefined && input.max !== null) {
    if (typeof input.max !== 'number' || !Number.isFinite(input.max) || input.max <= 0) {
      throw new Error(`${subject}的 max 必须为正数`);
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
      throw new Error(`${subject}的 indicators 必须为数组`);
    }
    if (rawIndicators.length > CHART_MAX_INDICATORS) {
      throw new Error(`${subject}的 indicators 不能超过 ${CHART_MAX_INDICATORS} 项`);
    }
    indicators = rawIndicators.map((item, index) => {
      const position = index + 1;
      if (!isPlainObject(item)) {
        throw new Error(`${subject}的第 ${position} 个指标配置格式错误`);
      }
      const name = readName(item.name, subject, `指标${position}`, `第 ${position} 个指标名称`);
      let max = 100;
      if (item.max !== undefined && item.max !== null) {
        if (typeof item.max !== 'number' || !Number.isFinite(item.max) || item.max <= 0) {
          throw new Error(`${subject}的第 ${position} 个指标 max 必须为正数`);
        }
        max = item.max;
      }
      return { name, max };
    });
  }
  return { indicators, series: normalizeNumberSeries(input.series, subject) };
}

function normalizeScatterData(input: Record<string, unknown>, subject: string): Record<string, unknown> {
  const rawSeries = input.series;
  if (rawSeries === undefined || rawSeries === null) {
    return { series: [] };
  }
  if (!Array.isArray(rawSeries)) {
    throw new Error(`${subject}的 series 必须为数组`);
  }
  if (rawSeries.length > CHART_MAX_SERIES) {
    throw new Error(`${subject}的 series 不能超过 ${CHART_MAX_SERIES} 个`);
  }
  const series = rawSeries.map((item, index) => {
    const position = index + 1;
    if (!isPlainObject(item)) {
      throw new Error(`${subject}的第 ${position} 个系列配置格式错误`);
    }
    const name = readName(item.name, subject, `系列${position}`, `第 ${position} 个系列名称`);
    if (!Array.isArray(item.data)) {
      throw new Error(`${subject}的第 ${position} 个系列 data 必须为数组`);
    }
    if (item.data.length > CHART_MAX_SCATTER_POINTS) {
      throw new Error(`${subject}的第 ${position} 个系列 data 不能超过 ${CHART_MAX_SCATTER_POINTS} 项`);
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
        throw new Error(`${subject}的第 ${position} 个系列 data 第 ${pointIndex + 1} 项必须为 [x, y] 数字坐标`);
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
    throw new Error(`${subject}缺少自定义图表 option 配置（需为 JSON 对象）`);
  }
  assertSafeJson(option, subject);
  let serialized: string;
  try {
    serialized = JSON.stringify(option);
  } catch {
    throw new Error(`${subject}的自定义图表 option 无法序列化`);
  }
  if (serialized.length > CHART_MAX_CUSTOM_OPTION_SIZE) {
    throw new Error(`${subject}的自定义图表 option 不能超过 ${CHART_MAX_CUSTOM_OPTION_SIZE} 个字符`);
  }
  return { option };
}

/** 按图表类型校验并规范化静态数据（前端；与后端同规则） */
export function normalizeChartData(chartType: ChartType, raw: unknown, subject: string): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new Error(`${subject}缺少数据配置（需为 JSON 对象）`);
  }
  switch (chartType) {
    case 'line':
    case 'area':
    case 'bar':
    case 'stripe':
      return {
        categories: normalizeCategories(raw.categories, subject),
        series: normalizeNumberSeries(raw.series, subject),
      };
    case 'pie':
    case 'funnel':
      return { items: normalizeItems(raw.items, subject) };
    case 'gauge':
      return normalizeGaugeData(raw, subject);
    case 'radar':
      return normalizeRadarData(raw, subject);
    case 'scatter':
      return normalizeScatterData(raw, subject);
    case 'custom':
      return normalizeCustomData(raw, subject);
    default:
      throw new Error(`不支持的图表类型「${String(chartType)}」`);
  }
}

/** 图表卡片标题：选填，去首尾空白，最长 64 字符 */
export function normalizeChartTitle(raw: unknown): string {
  if (raw === undefined || raw === null) {
    return '';
  }
  if (typeof raw !== 'string') {
    throw new Error('图表的标题必须是字符串');
  }
  const title = raw.trim();
  if (title.length > CHART_TITLE_MAX_LENGTH) {
    throw new Error(`图表的标题不能超过 ${CHART_TITLE_MAX_LENGTH} 个字符`);
  }
  return title;
}

/** 图表高度（px，120-800 整数；支持数字或数字字符串，缺省 300） */
export function normalizeChartHeight(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return CHART_DEFAULT_HEIGHT;
  }
  const parsed =
    typeof raw === 'number' ? raw : typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isInteger(parsed) || parsed < CHART_MIN_HEIGHT || parsed > CHART_MAX_HEIGHT) {
    throw new Error(`图表高度必须为 ${CHART_MIN_HEIGHT}-${CHART_MAX_HEIGHT} 的整数`);
  }
  return parsed;
}

/** 图表开关配置（设计器 switch 值为布尔；未提供取默认值） */
export function normalizeChartFlag(raw: unknown, fallback: boolean, label: string): boolean {
  if (raw === undefined || raw === null) {
    return fallback;
  }
  if (typeof raw !== 'boolean') {
    throw new Error(`图表的${label}配置必须为布尔值`);
  }
  return raw;
}

/** Mermaid 图表类型 → 设计器拖拽规则名（与 form-schema 对齐） */
export const MERMAID_COMPONENT_NAMES: Record<MermaidDiagramType, string> = {
  flowDiagram: 'lcFlowDiagram',
  sequenceDiagram: 'lcSequenceDiagram',
  classDiagram: 'lcClassDiagram',
  stateDiagram: 'lcStateDiagram',
  quadrantDiagram: 'lcQuadrantDiagram',
  mindmapDiagram: 'lcMindmapDiagram',
  timelineDiagram: 'lcTimelineDiagram',
  packetDiagram: 'lcPacketDiagram',
  kanbanDiagram: 'lcKanbanDiagram',
};

/** 设计器拖入 Mermaid 组件时的默认源码（均为合法示例，可替换） */
export const DEFAULT_MERMAID_SOURCE: Record<MermaidDiagramType, string> = {
  flowDiagram: 'flowchart TD\n  A[开始] --> B{是否通过}\n  B -->|是| C[结束]\n  B -->|否| D[退回修改]',
  sequenceDiagram:
    'sequenceDiagram\n  participant U as 用户\n  participant S as 系统\n  U->>S: 提交申请\n  S-->>U: 返回结果',
  classDiagram: 'classDiagram\n  class 表单 {\n    +String name\n    +save()\n  }\n  表单 <|-- 请假单',
  stateDiagram: 'stateDiagram-v2\n  [*] --> 草稿\n  草稿 --> 审批中: 提交\n  审批中 --> [*]: 通过',
  quadrantDiagram:
    'quadrantChart\n  title 任务优先级\n  x-axis 低影响 --> 高影响\n  y-axis 低成本 --> 高成本\n  quadrant-1 立即做\n  quadrant-2 计划做\n  quadrant-3 暂缓\n  quadrant-4 避免\n  任务A: [0.8, 0.7]',
  mindmapDiagram: 'mindmap\n  root((项目计划))\n    需求分析\n    方案设计\n    开发测试',
  timelineDiagram: 'timeline\n  title 项目里程碑\n  2024 : 立项\n  2025 : 上线',
  packetDiagram: 'packet-beta\n  0-15: "源端口"\n  16-31: "目的端口"\n  32-63: "序号"',
  kanbanDiagram:
    'kanban\n  todo[待办]\n    task1[需求评审]\n  doing[进行中]\n    task2[接口开发]\n  done[已完成]\n    task3[上线]',
};

const MERMAID_TITLE_MAX_LENGTH = 64;
const MERMAID_CONFIG_MAX_SIZE = 4000;

/** Mermaid 卡片标题：选填，去首尾空白，最长 64 字符 */
export function normalizeMermaidTitle(raw: unknown): string {
  if (raw === undefined || raw === null) {
    return '';
  }
  if (typeof raw !== 'string') {
    throw new Error('Mermaid 图表的标题必须是字符串');
  }
  const title = raw.trim();
  if (title.length > MERMAID_TITLE_MAX_LENGTH) {
    throw new Error(`Mermaid 图表的标题不能超过 ${MERMAID_TITLE_MAX_LENGTH} 个字符`);
  }
  return title;
}

/** Mermaid 初始化配置规范化：普通 JSON 对象，安全键校验 + 长度上限（与后端同规则） */
export function normalizeMermaidConfig(raw: unknown, subject: string): Record<string, unknown> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (!isPlainObject(raw)) {
    throw new Error(`${subject}的配置必须为 JSON 对象`);
  }
  assertSafeJson(raw, subject);
  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw new Error(`${subject}的配置无法序列化`);
  }
  if (serialized.length > MERMAID_CONFIG_MAX_SIZE) {
    throw new Error(`${subject}的配置不能超过 ${MERMAID_CONFIG_MAX_SIZE} 个字符`);
  }
  return JSON.parse(serialized) as Record<string, unknown>;
}

/** Mermaid 主题规范化：缺省/空串为 auto（跟随应用双主题），其余须在主题白名单内 */
export function normalizeMermaidTheme(raw: unknown, subject: string): MermaidTheme {
  if (raw === undefined || raw === null || raw === '') {
    return 'auto';
  }
  if (typeof raw !== 'string' || !(MERMAID_THEMES as readonly string[]).includes(raw)) {
    throw new Error(`${subject}不支持的主题「${String(raw)}」`);
  }
  return raw as MermaidTheme;
}

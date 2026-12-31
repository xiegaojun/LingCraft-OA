import type {
  DashboardChartStyle,
  DashboardChartType,
  DashboardMermaidDiagramType,
  DashboardMermaidTheme,
  DashboardMetricAgg,
  FormField,
} from '@/types/api';

/**
 * 看板图表配置规则（与服务端 dashboard 模块白名单保持一致）。
 * 图表类型：聚合类 metric/bar/line/pie/area/stripe/funnel/gauge/radar/scatter、数据卡片 card、
 * 静态类 custom（原始 ECharts option）/ mermaid（Mermaid 9 种图表种类）。
 */
export const CHART_TYPES: DashboardChartType[] = [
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
  'card',
  'custom',
  'mermaid',
];

export const CHART_TYPE_LABELS: Record<DashboardChartType, string> = {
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

/** 数据卡片最多指标数（与服务端校验一致） */
export const DASHBOARD_CARD_MAX_METRICS = 4;

/** 需要选择维度字段的聚合图表类型 */
export const DIMENSION_REQUIRED_TYPES: DashboardChartType[] = [
  'bar',
  'line',
  'pie',
  'area',
  'stripe',
  'funnel',
  'radar',
  'scatter',
];

/** 支持样式配置（图例/数值标签/平滑/环形）的 ECharts 数据驱动图表类型 */
export const STYLE_CHART_TYPES: DashboardChartType[] = [
  'bar',
  'line',
  'pie',
  'area',
  'stripe',
  'funnel',
  'gauge',
  'radar',
  'scatter',
];

export const DEFAULT_CHART_STYLE: DashboardChartStyle = {
  showLegend: true,
  showLabel: false,
  smooth: true,
  doughnut: true,
};

export const MERMAID_DIAGRAM_OPTIONS: Array<{ value: DashboardMermaidDiagramType; label: string }> = [
  { value: 'flowDiagram', label: '流程图' },
  { value: 'sequenceDiagram', label: '时序图' },
  { value: 'classDiagram', label: '类图' },
  { value: 'stateDiagram', label: '状态图' },
  { value: 'quadrantDiagram', label: '象限图' },
  { value: 'mindmapDiagram', label: '思维导图' },
  { value: 'timelineDiagram', label: '时间线图' },
  { value: 'packetDiagram', label: '数据包图' },
  { value: 'kanbanDiagram', label: '看板图' },
];

export const MERMAID_THEME_OPTIONS: Array<{ value: DashboardMermaidTheme; label: string }> = [
  { value: 'auto', label: '跟随主题' },
  { value: 'default', label: '浅色（default）' },
  { value: 'dark', label: '深色（dark）' },
  { value: 'forest', label: '森林（forest）' },
  { value: 'neutral', label: '中性（neutral）' },
  { value: 'base', label: '基础（base）' },
];

/** Mermaid 9 种图表种类的默认合法源码（设计器新增时填入，可替换） */
export const DEFAULT_MERMAID_SOURCES: Record<DashboardMermaidDiagramType, string> = {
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

/** 自定义图表默认 option（合法示例，可在配置面板编辑 JSON 替换） */
export const DEFAULT_CUSTOM_OPTION: Record<string, unknown> = {
  tooltip: { trigger: 'axis' },
  xAxis: { type: 'category', data: ['A', 'B', 'C'] },
  yAxis: { type: 'value' },
  series: [{ type: 'bar', data: [5, 8, 3] }],
};

/** 静态图表（不依赖表单聚合，源码/配置直接渲染）；#65 起 custom 可选绑定单数据源表单 */
export function isStaticChartType(type: DashboardChartType): boolean {
  return type === 'custom' || type === 'mermaid';
}

/** 自定义图表数据源条数上限（与服务端一致：1-1000 整数，缺省 1000） */
export const CUSTOM_SOURCE_LIMIT_MAX = 1000;
export const CUSTOM_SOURCE_LIMIT_DEFAULT = 1000;

/** 自定义图表变量白名单函数（与服务端一致） */
export const CUSTOM_VARIABLE_FUNCTIONS = [
  'PLUCK',
  'DISTINCT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'COUNT',
  'SORT',
  'LIMIT',
  'GET',
] as const;

/** 子表单/表格表单族（JSON 行数组）不作为自定义图表数据源字段（与服务端一致） */
const CUSTOM_SOURCE_EXCLUDED_FIELD_TYPES = new Set([
  'subform',
  'tableForm',
  'tableFormPro',
  'nestedTableForm',
  'nestedSubTableForm',
  'infiniteTableForm',
]);

/** 可作为自定义图表数据源字段的字段：未隐藏且非子表单/表格表单族 */
export function customSourceFields(fields: FormField[]): FormField[] {
  return fields.filter((field) => !field.hidden && !CUSTOM_SOURCE_EXCLUDED_FIELD_TYPES.has(field.type));
}

/** 需要选择维度字段 */
export function requiresDimension(type: DashboardChartType): boolean {
  return DIMENSION_REQUIRED_TYPES.includes(type);
}

/** 支持样式配置 */
export function supportsStyle(type: DashboardChartType): boolean {
  return STYLE_CHART_TYPES.includes(type);
}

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

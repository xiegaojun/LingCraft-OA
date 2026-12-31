<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { GridItem, GridLayout } from 'grid-layout-plus';
import { createDashboard, fetchDashboardOptions, previewDashboardChart, updateDashboard } from '@/api/dashboards';
import { ApiError } from '@/api/http';
import type {
  DashboardCardConfig,
  DashboardCardMetric,
  DashboardChart,
  DashboardChartData,
  DashboardChartStyle,
  DashboardChartType,
  DashboardCustomConfig,
  DashboardFormOption,
  DashboardItem,
  DashboardMermaidDiagramType,
  DashboardMermaidTheme,
  DashboardMetricAgg,
  FormField,
  ViewFilter,
} from '@/types/api';
import DashboardChartView from './DashboardChart.vue';
import DashboardFilterEditor from './DashboardFilterEditor.vue';
import {
  CHART_TYPES,
  CHART_TYPE_LABELS,
  CUSTOM_SOURCE_LIMIT_DEFAULT,
  CUSTOM_SOURCE_LIMIT_MAX,
  DASHBOARD_CARD_MAX_METRICS,
  DASHBOARD_GRID_COLS,
  DEFAULT_CHART_STYLE,
  DEFAULT_CUSTOM_OPTION,
  DEFAULT_MERMAID_SOURCES,
  MERMAID_DIAGRAM_OPTIONS,
  MERMAID_THEME_OPTIONS,
  METRIC_AGGS,
  METRIC_AGG_LABELS,
  chartDisplayTitle,
  customSourceFields,
  dimensionFields,
  filterableFields,
  isStaticChartType,
  numericFields,
  requiresDimension,
  supportsStyle,
} from './dashboard-rules';

/**
 * 看板设计器：基于 grid-layout-plus 的 12 列网格画布，添加并拖拽/调整图表卡片
 * （聚合类 metric/bar/line/pie/area/stripe/funnel/gauge/radar/scatter、数据卡片 card、自定义图表 custom、Mermaid 图表 mermaid）；
 * 每个聚合图表配置数据源（表单、维度、指标、第二指标、筛选、样式/范围）并可预览数据；
 * 数据卡片同一表单下配置最多 4 个指标（各自聚合/可选维度/筛选）；自定义图表可选绑定单个数据源表单
 * （字段白名单/筛选/排序/条数上限）与 JSON 变量（白名单函数 + `${变量名}` 占位符，服务端求值），Mermaid 按源码实时渲染。
 * 保存后重新打开恢复布局与配置。
 */
const props = defineProps<{
  dashboard: DashboardItem | null;
}>();

const emit = defineEmits<{
  (event: 'saved'): void;
  (event: 'cancel'): void;
}>();

interface LayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PreviewState {
  loading: boolean;
  error: string;
  data: DashboardChartData | null;
}

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneCharts(source: DashboardChart[]): DashboardChart[] {
  return cloneValue(source);
}

function toLayoutItem(chart: DashboardChart): LayoutItem {
  return { i: chart.id, x: chart.layout.x, y: chart.layout.y, w: chart.layout.w, h: chart.layout.h };
}

function emptyCardMetric(): DashboardCardMetric {
  return { label: '', agg: 'count', field: null, dimension: null, filters: [] };
}

function emptyCardConfig(): DashboardCardConfig {
  return { description: '', icon: '', unit: '', metrics: [emptyCardMetric()] };
}

/** 按图表类型创建默认配置（新增卡片时调用） */
function createChart(type: DashboardChartType, id: string, y: number): DashboardChart {
  const staticType = isStaticChartType(type);
  const compact = type === 'metric' || type === 'card';
  const chart: DashboardChart = {
    id,
    type,
    title: '',
    layout: { x: 0, y, w: compact ? 4 : 6, h: compact ? 3 : 4 },
    formId: staticType ? null : (formOptions.value[0]?.id ?? 0),
    dimension: null,
    metric: type === 'card' || staticType ? null : { agg: 'count', field: null },
    filters: [],
  };
  if (supportsStyle(type)) {
    chart.style = { ...DEFAULT_CHART_STYLE };
  }
  if (type === 'gauge') {
    chart.gauge = { min: 0, max: 100 };
  }
  if (type === 'radar') {
    chart.radar = { max: null };
  }
  if (type === 'scatter') {
    chart.xMetric = { agg: 'count', field: null };
  }
  if (type === 'card') {
    chart.card = emptyCardConfig();
  }
  if (type === 'custom') {
    chart.custom = { option: cloneValue(DEFAULT_CUSTOM_OPTION) };
  }
  if (type === 'mermaid') {
    chart.mermaid = {
      diagramType: 'flowDiagram',
      source: DEFAULT_MERMAID_SOURCES.flowDiagram,
      theme: 'auto',
      config: {},
    };
  }
  return chart;
}

const name = ref(props.dashboard?.name ?? '');
const charts = ref<DashboardChart[]>(cloneCharts(props.dashboard?.charts ?? []));
const layout = ref<LayoutItem[]>(charts.value.map(toLayoutItem));
const formOptions = ref<DashboardFormOption[]>([]);
const loading = ref(true);
const loadError = ref('');
const saving = ref(false);
const errorMessage = ref('');
const selectedId = ref<string | null>(charts.value[0]?.id ?? null);
const previews = reactive<Record<string, PreviewState>>({});
const customDrafts = reactive<Record<string, string>>({});
const customErrors = reactive<Record<string, string>>({});
const customVariableDrafts = reactive<Record<string, string>>({});
const customVariableErrors = reactive<Record<string, string>>({});
const mermaidDrafts = reactive<Record<string, string>>({});
const mermaidErrors = reactive<Record<string, string>>({});

const selectedChart = computed<DashboardChart | null>(
  () => charts.value.find((chart) => chart.id === selectedId.value) ?? null,
);

const currentStyle = computed<DashboardChartStyle>(() => selectedChart.value?.style ?? DEFAULT_CHART_STYLE);

function syncChartsFromLayout(items: LayoutItem[]): void {
  for (const item of items) {
    const chart = charts.value.find((entry) => entry.id === String(item.i));
    if (chart) {
      chart.layout = { x: item.x, y: item.y, w: item.w, h: item.h };
    }
  }
}

// grid-layout-plus 会原地修改 layout 数组项（x/y/w/h），必须 deep 监听才能同步回 charts[].layout
watch(layout, (items) => syncChartsFromLayout(items), { deep: true });

/**
 * 网格渲染项：以 layout 为布局的唯一数据源（GridItem 的 x/y/w/h 直接读取 layout 项，
 * 拖动/调整大小时原地更新即可即时反映到 GridItem props，不再从 charts[].layout 回读导致 resizeend 弹回）。
 */
const gridEntries = computed(() =>
  layout.value
    .map((item) => ({ item, chart: charts.value.find((chart) => chart.id === item.i) }))
    .filter((entry): entry is { item: LayoutItem; chart: DashboardChart } => Boolean(entry.chart)),
);

function onLayoutUpdated(items: Array<{ i: number | string; x: number; y: number; w: number; h: number }>): void {
  syncChartsFromLayout(items.map((item) => ({ i: String(item.i), x: item.x, y: item.y, w: item.w, h: item.h })));
}

async function loadOptions(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    formOptions.value = await fetchDashboardOptions();
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '表单候选项加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadOptions();
});

// ---------- 图表卡片增删选 ----------

function nextChartId(): string {
  let counter = 1;
  while (charts.value.some((chart) => chart.id === `chart-${counter}`)) {
    counter += 1;
  }
  return `chart-${counter}`;
}

function addChart(type: DashboardChartType): void {
  const y = charts.value.reduce((max, chart) => Math.max(max, chart.layout.y + chart.layout.h), 0);
  const chart = createChart(type, nextChartId(), y);
  charts.value.push(chart);
  layout.value = [...layout.value, toLayoutItem(chart)];
  selectedId.value = chart.id;
}

function selectChart(id: string): void {
  selectedId.value = id;
}

function removeChart(id: string): void {
  charts.value = charts.value.filter((chart) => chart.id !== id);
  layout.value = layout.value.filter((item) => item.i !== id);
  delete previews[id];
  delete customDrafts[id];
  delete customErrors[id];
  delete customVariableDrafts[id];
  delete customVariableErrors[id];
  delete mermaidDrafts[id];
  delete mermaidErrors[id];
  if (selectedId.value === id) {
    selectedId.value = charts.value[0]?.id ?? null;
  }
}

// ---------- 选中图表的数据源配置 ----------

/** 当前选中图表的数据源表单字段（未选表单时为空数组） */
function fieldsOf(): FormField[] {
  const chart = selectedChart.value;
  if (!chart) {
    return [];
  }
  return formOptions.value.find((form) => form.id === chart.formId)?.fields ?? [];
}

function dimensionOptions(): FormField[] {
  return dimensionFields(fieldsOf());
}

function metricFieldOptions(): FormField[] {
  return numericFields(fieldsOf());
}

function filterFields(): FormField[] {
  return filterableFields(fieldsOf());
}

function ensurePreview(id: string): PreviewState {
  if (!previews[id]) {
    previews[id] = { loading: false, error: '', data: null };
  }
  return previews[id];
}

function clearPreview(id: string): void {
  const state = previews[id];
  if (state) {
    state.data = null;
    state.error = '';
    state.loading = false;
  }
}

function touchPreview(chart: DashboardChart): void {
  clearPreview(chart.id);
}

function markPreviewDirty(): void {
  const chart = selectedChart.value;
  if (chart) {
    touchPreview(chart);
  }
}

function dimensionLabel(chart: DashboardChart): string {
  if (chart.type === 'gauge') {
    return '维度字段（仪表盘仅单值）';
  }
  if (chart.type === 'metric') {
    return '维度字段（可选）';
  }
  return '维度字段';
}

function dimensionPlaceholder(chart: DashboardChart): string {
  if (chart.type === 'metric') {
    return '无维度（返回单值）';
  }
  if (chart.type === 'gauge') {
    return '无维度（单值）';
  }
  return '请选择维度字段';
}

function onTitleInput(value: string): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  chart.title = value;
}

function onFormChange(formId: number): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  chart.formId = formId;
  chart.dimension = null;
  chart.filters = [];
  if (chart.type === 'card') {
    chart.card = {
      description: chart.card?.description ?? '',
      icon: chart.card?.icon ?? '',
      unit: chart.card?.unit ?? '',
      metrics: [emptyCardMetric()],
    };
  } else {
    chart.metric = { agg: 'count', field: null };
    if (chart.type === 'scatter') {
      chart.xMetric = { agg: 'count', field: null };
    }
  }
  touchPreview(chart);
}

function onDimensionChange(value: string): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  chart.dimension = value === '' ? null : value;
  touchPreview(chart);
}

function onAggChange(agg: DashboardMetricAgg): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  chart.metric = { agg, field: null };
  if (agg !== 'count') {
    const numeric = metricFieldOptions();
    if (numeric.length > 0) {
      chart.metric.field = numeric[0].name;
    }
  }
  touchPreview(chart);
}

function onMetricFieldChange(field: string): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  chart.metric = { agg: chart.metric?.agg ?? 'count', field: field === '' ? null : field };
  touchPreview(chart);
}

function onXAggChange(agg: DashboardMetricAgg): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  chart.xMetric = { agg, field: null };
  if (agg !== 'count') {
    const numeric = metricFieldOptions();
    if (numeric.length > 0) {
      chart.xMetric.field = numeric[0].name;
    }
  }
  touchPreview(chart);
}

function onXFieldChange(field: string): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  chart.xMetric = { agg: chart.xMetric?.agg ?? 'count', field: field === '' ? null : field };
  touchPreview(chart);
}

function onGaugeInput(key: 'min' | 'max', raw: string): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return;
  }
  const current = chart.gauge ?? { min: 0, max: 100 };
  chart.gauge = { ...current, [key]: num };
  touchPreview(chart);
}

function onRadarMaxInput(raw: string): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    chart.radar = { max: null };
    touchPreview(chart);
    return;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return;
  }
  chart.radar = { max: num };
  touchPreview(chart);
}

function onStyleChange(key: keyof DashboardChartStyle, value: boolean): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  chart.style = { ...(chart.style ?? DEFAULT_CHART_STYLE), [key]: value };
  touchPreview(chart);
}

function onChartFiltersChange(value: ViewFilter[]): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  chart.filters = value;
}

// ---------- 数据卡片 ----------

function cardMetricsOf(chart: DashboardChart): DashboardCardMetric[] {
  return chart.card?.metrics ?? [];
}

function ensureCard(chart: DashboardChart): DashboardCardConfig {
  if (!chart.card) {
    chart.card = emptyCardConfig();
  }
  return chart.card;
}

function onCardFieldChange(field: 'description' | 'icon' | 'unit', value: string): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const card = ensureCard(chart);
  card[field] = value;
}

function addCardMetric(): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const card = ensureCard(chart);
  if (card.metrics.length >= DASHBOARD_CARD_MAX_METRICS) {
    return;
  }
  card.metrics.push(emptyCardMetric());
  touchPreview(chart);
}

function removeCardMetric(index: number): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const card = ensureCard(chart);
  if (card.metrics.length <= 1) {
    return;
  }
  card.metrics.splice(index, 1);
  touchPreview(chart);
}

function onCardMetricLabelChange(metric: DashboardCardMetric, value: string): void {
  metric.label = value;
  markPreviewDirty();
}

function onCardMetricDimensionChange(metric: DashboardCardMetric, value: string): void {
  metric.dimension = value === '' ? null : value;
  markPreviewDirty();
}

function onCardMetricAggChange(metric: DashboardCardMetric, agg: DashboardMetricAgg): void {
  metric.agg = agg;
  metric.field = null;
  if (agg !== 'count') {
    const numeric = metricFieldOptions();
    if (numeric.length > 0) {
      metric.field = numeric[0].name;
    }
  }
  markPreviewDirty();
}

function onCardMetricFieldChange(metric: DashboardCardMetric, field: string): void {
  metric.field = field === '' ? null : field;
  markPreviewDirty();
}

function onCardMetricFiltersChange(metric: DashboardCardMetric, filters: ViewFilter[]): void {
  metric.filters = filters;
}

// ---------- 自定义图表 / Mermaid ----------

function ensureCustomConfig(chart: DashboardChart): DashboardCustomConfig {
  if (!chart.custom) {
    chart.custom = { option: cloneValue(DEFAULT_CUSTOM_OPTION) };
  }
  return chart.custom;
}

/** 自定义图表数据源表单的字段元数据（未选表单时为空数组） */
function customFormFields(): FormField[] {
  const chart = selectedChart.value;
  if (!chart?.formId) {
    return [];
  }
  return formOptions.value.find((form) => form.id === chart.formId)?.fields ?? [];
}

/** 可勾选的数据源字段（未隐藏且非子表单/表格表单族，与服务端白名单一致） */
function customFieldOptions(): FormField[] {
  return customSourceFields(customFormFields());
}

/** 已勾选的数据源字段（用于排序字段下拉） */
function customSelectedFieldOptions(): FormField[] {
  const selected = selectedChart.value?.custom?.fields ?? [];
  return customFieldOptions().filter((field) => selected.includes(field.name));
}

function customDraftOf(chart: DashboardChart): string {
  if (customDrafts[chart.id] === undefined) {
    customDrafts[chart.id] = JSON.stringify(chart.custom?.option ?? {}, null, 2);
  }
  return customDrafts[chart.id];
}

function onCustomOptionInput(raw: string): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  customDrafts[chart.id] = raw;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    customErrors[chart.id] = 'JSON 解析失败，请检查语法';
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    customErrors[chart.id] = '自定义图表 option 必须是 JSON 对象';
    return;
  }
  customErrors[chart.id] = '';
  chart.custom = { ...ensureCustomConfig(chart), option: parsed as Record<string, unknown> };
  touchPreview(chart);
}

function customVariablesDraftOf(chart: DashboardChart): string {
  if (customVariableDrafts[chart.id] === undefined) {
    const variables = chart.custom?.variables;
    customVariableDrafts[chart.id] =
      variables && Object.keys(variables).length > 0 ? JSON.stringify(variables, null, 2) : '';
  }
  return customVariableDrafts[chart.id];
}

function onCustomVariablesInput(raw: string): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  customVariableDrafts[chart.id] = raw;
  const custom = ensureCustomConfig(chart);
  if (raw.trim() === '') {
    customVariableErrors[chart.id] = '';
    delete custom.variables;
    touchPreview(chart);
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    customVariableErrors[chart.id] = 'JSON 解析失败，请检查语法';
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    customVariableErrors[chart.id] = '变量配置必须是 JSON 对象';
    return;
  }
  customVariableErrors[chart.id] = '';
  const variables = parsed as Record<string, unknown>;
  const next: DashboardCustomConfig = { ...custom };
  if (Object.keys(variables).length === 0) {
    delete next.variables;
  } else {
    next.variables = variables;
  }
  chart.custom = next;
  touchPreview(chart);
}

function onCustomFormChange(value: number | string | null | undefined): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const formId = typeof value === 'number' && value > 0 ? value : null;
  const custom = ensureCustomConfig(chart);
  chart.formId = formId;
  chart.filters = [];
  if (formId) {
    custom.fields = [];
    delete custom.sort;
  } else {
    delete custom.fields;
    delete custom.sort;
    delete custom.limit;
  }
  touchPreview(chart);
}

function onCustomFieldsChange(fields: string[]): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const custom = ensureCustomConfig(chart);
  custom.fields = fields;
  if (custom.sort && !fields.includes(custom.sort.field)) {
    delete custom.sort;
  }
  touchPreview(chart);
}

function onCustomSortFieldChange(field: string | null | undefined): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const custom = ensureCustomConfig(chart);
  if (!field) {
    delete custom.sort;
  } else {
    custom.sort = { field, order: custom.sort?.order ?? 'asc' };
  }
  touchPreview(chart);
}

function onCustomSortOrderChange(order: 'asc' | 'desc'): void {
  const chart = selectedChart.value;
  const sort = chart?.custom?.sort;
  if (!chart || !sort) {
    return;
  }
  chart.custom = { ...ensureCustomConfig(chart), sort: { field: sort.field, order } };
  touchPreview(chart);
}

function onCustomLimitInput(raw: string): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const custom = ensureCustomConfig(chart);
  const trimmed = raw.trim();
  if (trimmed === '') {
    const next: DashboardCustomConfig = { ...custom };
    delete next.limit;
    chart.custom = next;
    touchPreview(chart);
    return;
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > CUSTOM_SOURCE_LIMIT_MAX) {
    return;
  }
  chart.custom = { ...custom, limit: num };
  touchPreview(chart);
}

function mermaidConfigDraftOf(chart: DashboardChart): string {
  if (mermaidDrafts[chart.id] === undefined) {
    const config = chart.mermaid?.config ?? {};
    mermaidDrafts[chart.id] = Object.keys(config).length > 0 ? JSON.stringify(config, null, 2) : '';
  }
  return mermaidDrafts[chart.id];
}

function onMermaidDiagramChange(value: DashboardMermaidDiagramType): void {
  const chart = selectedChart.value;
  if (!chart?.mermaid) {
    return;
  }
  const previous = chart.mermaid.diagramType;
  const source = chart.mermaid.source;
  const nextSource =
    !source.trim() || source === DEFAULT_MERMAID_SOURCES[previous] ? DEFAULT_MERMAID_SOURCES[value] : source;
  chart.mermaid = { ...chart.mermaid, diagramType: value, source: nextSource };
}

function onMermaidThemeChange(value: DashboardMermaidTheme): void {
  const chart = selectedChart.value;
  if (!chart?.mermaid) {
    return;
  }
  chart.mermaid = { ...chart.mermaid, theme: value };
}

function onMermaidSourceInput(value: string): void {
  const chart = selectedChart.value;
  if (!chart?.mermaid) {
    return;
  }
  chart.mermaid = { ...chart.mermaid, source: value };
}

function onMermaidConfigInput(raw: string): void {
  const chart = selectedChart.value;
  if (!chart?.mermaid) {
    return;
  }
  mermaidDrafts[chart.id] = raw;
  if (raw.trim() === '') {
    mermaidErrors[chart.id] = '';
    chart.mermaid = { ...chart.mermaid, config: {} };
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    mermaidErrors[chart.id] = 'JSON 解析失败，请检查语法';
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    mermaidErrors[chart.id] = 'Mermaid 配置必须是 JSON 对象';
    return;
  }
  mermaidErrors[chart.id] = '';
  chart.mermaid = { ...chart.mermaid, config: parsed as Record<string, unknown> };
}

// ---------- 预览 ----------

async function runPreview(): Promise<void> {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const state = ensurePreview(chart.id);
  state.loading = true;
  state.error = '';
  try {
    const data = await previewDashboardChart({
      type: chart.type,
      formId: chart.formId,
      dimension: chart.dimension,
      metric: chart.metric ? { agg: chart.metric.agg, field: chart.metric.field } : null,
      filters: chart.filters.map((filter) => ({
        field: filter.field,
        operator: filter.operator,
        value: filter.value,
      })),
      ...(chart.style ? { style: cloneValue(chart.style) } : {}),
      ...(chart.gauge ? { gauge: cloneValue(chart.gauge) } : {}),
      ...(chart.radar ? { radar: cloneValue(chart.radar) } : {}),
      ...(chart.xMetric ? { xMetric: cloneValue(chart.xMetric) } : {}),
      ...(chart.card ? { card: cloneValue(chart.card) } : {}),
      ...(chart.custom ? { custom: cloneValue(chart.custom) } : {}),
      ...(chart.mermaid ? { mermaid: cloneValue(chart.mermaid) } : {}),
    });
    state.data = data;
  } catch (error) {
    state.data = null;
    state.error = error instanceof ApiError ? error.message : '预览失败，请稍后重试';
  } finally {
    state.loading = false;
  }
}

// ---------- 保存 ----------

async function handleSave(): Promise<void> {
  if (saving.value) {
    return;
  }
  saving.value = true;
  errorMessage.value = '';
  try {
    syncChartsFromLayout(layout.value);
    const payload = { name: name.value, charts: cloneCharts(charts.value) };
    if (props.dashboard) {
      await updateDashboard(props.dashboard.id, payload);
      ElMessage.success('看板已保存');
    } else {
      await createDashboard(payload);
      ElMessage.success('看板已创建');
    }
    emit('saved');
  } catch (error) {
    errorMessage.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="dashboard-designer" data-testid="dashboard-designer">
    <header class="designer-toolbar">
      <el-button size="small" data-testid="dashboard-designer-cancel" @click="emit('cancel')">返回</el-button>
      <el-input
        v-model="name"
        class="designer-name"
        size="small"
        placeholder="请输入看板名称"
        maxlength="64"
        data-testid="dashboard-designer-name"
      />
      <el-button
        size="small"
        type="primary"
        :loading="saving"
        data-testid="dashboard-designer-save"
        @click="handleSave"
      >
        保存看板
      </el-button>
    </header>

    <el-alert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      :closable="false"
      show-icon
      data-testid="dashboard-designer-error"
    />

    <div v-if="loading" class="designer-loading" data-testid="dashboard-designer-loading">加载中…</div>
    <div v-else-if="loadError" class="designer-load-error" data-testid="dashboard-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="loadOptions">重新加载</el-button>
    </div>

    <template v-else>
      <div class="designer-palette">
        <span class="palette-label">添加图表：</span>
        <el-button
          v-for="type in CHART_TYPES"
          :key="type"
          size="small"
          :data-testid="`dashboard-add-${type}`"
          @click="addChart(type)"
        >
          {{ CHART_TYPE_LABELS[type] }}
        </el-button>
        <span class="palette-hint">拖拽卡片标题栏移动、拖拽右下角调整大小；点击卡片配置参数</span>
      </div>

      <div class="designer-body">
        <div class="designer-canvas" data-testid="dashboard-canvas">
          <div v-if="charts.length === 0" class="canvas-empty" data-testid="dashboard-canvas-empty">
            暂无图表，点击上方「添加图表」创建指标卡、数据卡片、图表或 Mermaid 图表
          </div>
          <GridLayout
            v-model:layout="layout"
            :col-num="DASHBOARD_GRID_COLS"
            :row-height="30"
            :margin="[10, 10]"
            :is-draggable="true"
            :is-resizable="true"
            :vertical-compact="false"
            :responsive="false"
            :use-css-transforms="true"
            @layout-updated="onLayoutUpdated"
          >
            <GridItem
              v-for="entry in gridEntries"
              :key="entry.chart.id"
              :i="entry.item.i"
              :x="entry.item.x"
              :y="entry.item.y"
              :w="entry.item.w"
              :h="entry.item.h"
              drag-ignore-from=".chart-card-body, .chart-card-close"
            >
              <div
                class="chart-card"
                :class="{ 'is-selected': selectedId === entry.chart.id }"
                data-testid="dashboard-chart-card"
                :data-chart-id="entry.chart.id"
                :data-chart-type="entry.chart.type"
                @click="selectChart(entry.chart.id)"
              >
                <header class="chart-card-head">
                  <span class="chart-card-title" data-testid="dashboard-chart-title">
                    {{ chartDisplayTitle(entry.chart.type, entry.chart.title) }}
                  </span>
                  <span class="chart-card-type">{{ CHART_TYPE_LABELS[entry.chart.type] }}</span>
                  <button
                    type="button"
                    class="chart-card-close"
                    title="删除图表"
                    data-testid="chart-card-delete"
                    @click.stop="removeChart(entry.chart.id)"
                  >
                    ×
                  </button>
                </header>
                <div class="chart-card-body">
                  <DashboardChartView
                    :chart="entry.chart"
                    :data="previews[entry.chart.id]?.data ?? null"
                    :loading="previews[entry.chart.id]?.loading ?? false"
                    :error="previews[entry.chart.id]?.error ?? ''"
                  />
                </div>
              </div>
            </GridItem>
          </GridLayout>
        </div>

        <aside class="designer-panel" data-testid="chart-config-panel">
          <template v-if="selectedChart">
            <h3 class="panel-title">图表配置 · {{ CHART_TYPE_LABELS[selectedChart.type] }}</h3>
            <el-form label-position="top" size="small" @submit.prevent>
              <el-form-item label="图表标题">
                <el-input
                  :model-value="selectedChart.title"
                  placeholder="如：订单总数"
                  maxlength="64"
                  data-testid="chart-config-title"
                  @update:model-value="onTitleInput"
                />
              </el-form-item>

              <!-- Mermaid 图表：源码/种类/主题/初始化配置 -->
              <template v-if="selectedChart.type === 'mermaid'">
                <el-form-item label="图表种类" required>
                  <el-select
                    :model-value="selectedChart.mermaid?.diagramType ?? 'flowDiagram'"
                    class="panel-control"
                    data-testid="chart-config-mermaid-diagram"
                    @update:model-value="(value: DashboardMermaidDiagramType) => onMermaidDiagramChange(value)"
                  >
                    <el-option
                      v-for="item in MERMAID_DIAGRAM_OPTIONS"
                      :key="item.value"
                      :label="item.label"
                      :value="item.value"
                    />
                  </el-select>
                </el-form-item>
                <el-form-item label="主题">
                  <el-select
                    :model-value="selectedChart.mermaid?.theme ?? 'auto'"
                    class="panel-control"
                    data-testid="chart-config-mermaid-theme"
                    @update:model-value="(value: DashboardMermaidTheme) => onMermaidThemeChange(value)"
                  >
                    <el-option
                      v-for="item in MERMAID_THEME_OPTIONS"
                      :key="item.value"
                      :label="item.label"
                      :value="item.value"
                    />
                  </el-select>
                </el-form-item>
                <el-form-item label="Mermaid 源码" required>
                  <el-input
                    type="textarea"
                    :rows="8"
                    :model-value="selectedChart.mermaid?.source ?? ''"
                    data-testid="chart-config-mermaid-source"
                    @update:model-value="(value: string) => onMermaidSourceInput(value)"
                  />
                </el-form-item>
                <el-form-item label="初始化配置（JSON，可选）">
                  <el-input
                    type="textarea"
                    :rows="3"
                    :model-value="mermaidConfigDraftOf(selectedChart)"
                    placeholder='如：{ "fontFamily": "monospace" }'
                    data-testid="chart-config-mermaid-config"
                    @update:model-value="(value: string) => onMermaidConfigInput(value)"
                  />
                  <p
                    v-if="mermaidErrors[selectedChart.id]"
                    class="panel-error"
                    data-testid="chart-config-mermaid-config-error"
                  >
                    {{ mermaidErrors[selectedChart.id] }}
                  </p>
                </el-form-item>
                <p class="panel-hint">
                  Mermaid 图表按源码实时渲染（securityLevel:
                  strict）；主题「跟随主题」随深/浅色主题切换；非法源码在卡片中显示错误态不崩溃。
                </p>
              </template>

              <!-- 自定义图表：可选单数据源 + 变量 JSON + 原始 ECharts option -->
              <template v-else-if="selectedChart.type === 'custom'">
                <el-form-item label="数据源表单（可选，单个）">
                  <el-select
                    :model-value="selectedChart.formId && selectedChart.formId > 0 ? selectedChart.formId : null"
                    class="panel-control"
                    placeholder="不绑定数据源，直接渲染 option"
                    filterable
                    clearable
                    data-testid="chart-config-custom-form"
                    @update:model-value="(value: number | string | null | undefined) => onCustomFormChange(value)"
                  >
                    <el-option v-for="form in formOptions" :key="form.id" :label="form.name" :value="form.id" />
                  </el-select>
                </el-form-item>
                <template v-if="selectedChart.formId">
                  <el-form-item label="数据源字段（白名单，可多选）" required>
                    <el-select
                      :model-value="selectedChart.custom?.fields ?? []"
                      class="panel-control"
                      multiple
                      collapse-tags
                      collapse-tags-tooltip
                      placeholder="勾选需要返回的字段"
                      data-testid="chart-config-custom-fields"
                      @update:model-value="(value: string[]) => onCustomFieldsChange(value)"
                    >
                      <el-option
                        v-for="field in customFieldOptions()"
                        :key="field.name"
                        :label="`${field.label}（${field.name}）`"
                        :value="field.name"
                      />
                    </el-select>
                  </el-form-item>
                  <div class="custom-source-row">
                    <el-form-item label="排序字段（可选）">
                      <el-select
                        :model-value="selectedChart.custom?.sort?.field ?? ''"
                        class="panel-control"
                        clearable
                        placeholder="不排序"
                        data-testid="chart-config-custom-sort-field"
                        @update:model-value="(value: string) => onCustomSortFieldChange(value || null)"
                      >
                        <el-option
                          v-for="field in customSelectedFieldOptions()"
                          :key="field.name"
                          :label="`${field.label}（${field.name}）`"
                          :value="field.name"
                        />
                      </el-select>
                    </el-form-item>
                    <el-form-item label="排序方向">
                      <el-select
                        :model-value="selectedChart.custom?.sort?.order ?? 'asc'"
                        class="panel-control"
                        :disabled="!selectedChart.custom?.sort"
                        data-testid="chart-config-custom-sort-order"
                        @update:model-value="(value: 'asc' | 'desc') => onCustomSortOrderChange(value)"
                      >
                        <el-option label="升序" value="asc" />
                        <el-option label="降序" value="desc" />
                      </el-select>
                    </el-form-item>
                  </div>
                  <el-form-item label="条数上限（1-1000，留空默认 1000）">
                    <el-input
                      :model-value="selectedChart.custom?.limit === undefined ? '' : String(selectedChart.custom.limit)"
                      type="number"
                      :min="1"
                      :max="CUSTOM_SOURCE_LIMIT_MAX"
                      :placeholder="`默认 ${CUSTOM_SOURCE_LIMIT_DEFAULT}`"
                      data-testid="chart-config-custom-limit"
                      @update:model-value="(value: string) => onCustomLimitInput(value)"
                    />
                  </el-form-item>
                  <DashboardFilterEditor
                    :model-value="selectedChart.filters"
                    :fields="customFieldOptions()"
                    testid-prefix="custom-filter"
                    @update:model-value="onChartFiltersChange"
                    @change="markPreviewDirty"
                  />
                </template>
                <el-form-item label="变量（JSON，可选）">
                  <el-input
                    type="textarea"
                    :rows="5"
                    :model-value="customVariablesDraftOf(selectedChart)"
                    placeholder='如：{ "titles": "PLUCK($rows, \"title\")", "total": "SUM(PLUCK($rows, \"amount\"))" }'
                    data-testid="chart-config-custom-variables"
                    @update:model-value="(value: string) => onCustomVariablesInput(value)"
                  />
                  <p
                    v-if="customVariableErrors[selectedChart.id]"
                    class="panel-error"
                    data-testid="chart-config-custom-variables-error"
                  >
                    {{ customVariableErrors[selectedChart.id] }}
                  </p>
                </el-form-item>
                <el-form-item label="ECharts option（JSON）" required>
                  <el-input
                    type="textarea"
                    :rows="12"
                    :model-value="customDraftOf(selectedChart)"
                    data-testid="chart-config-custom-option"
                    @update:model-value="(value: string) => onCustomOptionInput(value)"
                  />
                  <p v-if="customErrors[selectedChart.id]" class="panel-error" data-testid="chart-config-custom-error">
                    {{ customErrors[selectedChart.id] }}
                  </p>
                </el-form-item>
                <div class="panel-actions">
                  <el-button
                    size="small"
                    type="primary"
                    plain
                    :loading="previews[selectedChart.id]?.loading ?? false"
                    data-testid="chart-config-preview"
                    @click="runPreview"
                  >
                    预览数据
                  </el-button>
                </div>
                <p v-if="previews[selectedChart.id]?.error" class="panel-error" data-testid="chart-preview-error">
                  {{ previews[selectedChart.id]?.error }}
                </p>
                <p v-else class="panel-hint">
                  自定义图表直接按 option 渲染（JSON 对象，≤20KB）；未指定 color 时自动使用当前主题图表调色板。
                  绑定数据源或定义变量后由服务端求值：变量仅允许白名单函数
                  PLUCK/DISTINCT/SUM/AVG/MIN/MAX/COUNT/SORT/LIMIT/GET，占位符 `${变量名}`
                  整值替换为真实类型、子串做字符串插值；内置变量 $rows（原始行）与 $count（筛选匹配总数）。
                </p>
              </template>

              <!-- 聚合图表与数据卡片 -->
              <template v-else>
                <el-form-item label="数据源表单" required>
                  <el-select
                    :model-value="selectedChart.formId && selectedChart.formId > 0 ? selectedChart.formId : null"
                    class="panel-control"
                    placeholder="请选择数据源表单"
                    filterable
                    data-testid="chart-config-form"
                    @update:model-value="(value: number) => onFormChange(value)"
                  >
                    <el-option v-for="form in formOptions" :key="form.id" :label="form.name" :value="form.id" />
                  </el-select>
                  <p v-if="formOptions.length === 0" class="panel-hint">暂无可用表单，请先在「表单设计」中创建表单。</p>
                </el-form-item>

                <!-- 数据卡片：说明/图标/单位 + 最多 4 个指标 -->
                <template v-if="selectedChart.type === 'card'">
                  <el-form-item label="卡片说明">
                    <el-input
                      :model-value="selectedChart.card?.description ?? ''"
                      maxlength="200"
                      placeholder="如：本月订单概览"
                      data-testid="chart-config-card-description"
                      @update:model-value="(value: string) => onCardFieldChange('description', value)"
                    />
                  </el-form-item>
                  <el-form-item label="图标（文字/emoji）">
                    <el-input
                      :model-value="selectedChart.card?.icon ?? ''"
                      maxlength="64"
                      placeholder="如：📊"
                      data-testid="chart-config-card-icon"
                      @update:model-value="(value: string) => onCardFieldChange('icon', value)"
                    />
                  </el-form-item>
                  <el-form-item label="单位">
                    <el-input
                      :model-value="selectedChart.card?.unit ?? ''"
                      maxlength="16"
                      placeholder="如：元"
                      data-testid="chart-config-card-unit"
                      @update:model-value="(value: string) => onCardFieldChange('unit', value)"
                    />
                  </el-form-item>
                  <div class="panel-section-head">
                    <span class="panel-section-title">数据指标（最多 {{ DASHBOARD_CARD_MAX_METRICS }} 个）</span>
                    <el-button
                      size="small"
                      link
                      type="primary"
                      :disabled="cardMetricsOf(selectedChart).length >= DASHBOARD_CARD_MAX_METRICS"
                      data-testid="card-metric-add"
                      @click="addCardMetric"
                    >
                      添加指标
                    </el-button>
                  </div>
                  <div
                    v-for="(metric, metricIndex) in cardMetricsOf(selectedChart)"
                    :key="metricIndex"
                    class="card-metric-item"
                    data-testid="card-metric-item"
                  >
                    <div class="card-metric-head">
                      <span class="filter-row-index">指标 {{ metricIndex + 1 }}</span>
                      <el-button
                        size="small"
                        link
                        type="danger"
                        :disabled="cardMetricsOf(selectedChart).length <= 1"
                        data-testid="card-metric-remove"
                        @click="removeCardMetric(metricIndex)"
                      >
                        移除
                      </el-button>
                    </div>
                    <el-form-item label="指标名称">
                      <el-input
                        :model-value="metric.label"
                        maxlength="32"
                        placeholder="如：总金额"
                        data-testid="card-metric-label"
                        @update:model-value="(value: string) => onCardMetricLabelChange(metric, value)"
                      />
                    </el-form-item>
                    <el-form-item label="维度字段（可选，用于趋势/对比）">
                      <el-select
                        :model-value="metric.dimension ?? ''"
                        class="panel-control"
                        placeholder="无维度（返回单值）"
                        data-testid="card-metric-dimension"
                        @update:model-value="(value: string) => onCardMetricDimensionChange(metric, value)"
                      >
                        <el-option label="无维度（单值）" value="" />
                        <el-option
                          v-for="field in dimensionOptions()"
                          :key="field.name"
                          :label="`${field.label}（${field.name}）`"
                          :value="field.name"
                        />
                      </el-select>
                    </el-form-item>
                    <el-form-item label="指标统计方式" required>
                      <el-select
                        :model-value="metric.agg"
                        class="panel-control"
                        data-testid="card-metric-agg"
                        @update:model-value="(value: DashboardMetricAgg) => onCardMetricAggChange(metric, value)"
                      >
                        <el-option v-for="agg in METRIC_AGGS" :key="agg" :label="METRIC_AGG_LABELS[agg]" :value="agg" />
                      </el-select>
                    </el-form-item>
                    <el-form-item label="指标字段" :required="metric.agg !== 'count'">
                      <el-select
                        :model-value="metric.field ?? ''"
                        class="panel-control"
                        :disabled="metric.agg === 'count'"
                        :placeholder="metric.agg === 'count' ? '计数无需字段' : '请选择数值字段'"
                        data-testid="card-metric-field"
                        @update:model-value="(value: string) => onCardMetricFieldChange(metric, value)"
                      >
                        <el-option
                          v-for="field in metricFieldOptions()"
                          :key="field.name"
                          :label="`${field.label}（${field.name}）`"
                          :value="field.name"
                        />
                      </el-select>
                    </el-form-item>
                    <DashboardFilterEditor
                      :model-value="metric.filters"
                      :fields="filterFields()"
                      testid-prefix="card-filter"
                      @update:model-value="(value: ViewFilter[]) => onCardMetricFiltersChange(metric, value)"
                      @change="markPreviewDirty"
                    />
                  </div>
                </template>

                <!-- 聚合图表（指标卡/柱状/折线/饼/面积/横向条形/漏斗/仪表盘/雷达/散点） -->
                <template v-else>
                  <el-form-item
                    :label="dimensionLabel(selectedChart)"
                    :required="requiresDimension(selectedChart.type)"
                  >
                    <el-select
                      :model-value="selectedChart.dimension ?? ''"
                      class="panel-control"
                      :disabled="selectedChart.type === 'gauge'"
                      :placeholder="dimensionPlaceholder(selectedChart)"
                      data-testid="chart-config-dimension"
                      @update:model-value="(value: string) => onDimensionChange(value)"
                    >
                      <el-option
                        v-if="selectedChart.type === 'metric' || selectedChart.type === 'gauge'"
                        label="无维度（单值）"
                        value=""
                      />
                      <el-option
                        v-for="field in dimensionOptions()"
                        :key="field.name"
                        :label="`${field.label}（${field.name}）`"
                        :value="field.name"
                      />
                    </el-select>
                  </el-form-item>
                  <el-form-item label="指标统计方式" required>
                    <el-select
                      :model-value="selectedChart.metric?.agg ?? 'count'"
                      class="panel-control"
                      data-testid="chart-config-agg"
                      @update:model-value="(value: DashboardMetricAgg) => onAggChange(value)"
                    >
                      <el-option v-for="agg in METRIC_AGGS" :key="agg" :label="METRIC_AGG_LABELS[agg]" :value="agg" />
                    </el-select>
                  </el-form-item>
                  <el-form-item label="指标字段" :required="(selectedChart.metric?.agg ?? 'count') !== 'count'">
                    <el-select
                      :model-value="selectedChart.metric?.field ?? ''"
                      class="panel-control"
                      :disabled="(selectedChart.metric?.agg ?? 'count') === 'count'"
                      :placeholder="
                        (selectedChart.metric?.agg ?? 'count') === 'count' ? '计数无需字段' : '请选择数值字段'
                      "
                      data-testid="chart-config-metric-field"
                      @update:model-value="(value: string) => onMetricFieldChange(value)"
                    >
                      <el-option
                        v-for="field in metricFieldOptions()"
                        :key="field.name"
                        :label="`${field.label}（${field.name}）`"
                        :value="field.name"
                      />
                    </el-select>
                  </el-form-item>
                  <template v-if="selectedChart.type === 'scatter'">
                    <el-form-item label="X 轴指标统计方式" required>
                      <el-select
                        :model-value="selectedChart.xMetric?.agg ?? 'count'"
                        class="panel-control"
                        data-testid="chart-config-x-agg"
                        @update:model-value="(value: DashboardMetricAgg) => onXAggChange(value)"
                      >
                        <el-option v-for="agg in METRIC_AGGS" :key="agg" :label="METRIC_AGG_LABELS[agg]" :value="agg" />
                      </el-select>
                    </el-form-item>
                    <el-form-item label="X 轴指标字段" :required="(selectedChart.xMetric?.agg ?? 'count') !== 'count'">
                      <el-select
                        :model-value="selectedChart.xMetric?.field ?? ''"
                        class="panel-control"
                        :disabled="(selectedChart.xMetric?.agg ?? 'count') === 'count'"
                        :placeholder="
                          (selectedChart.xMetric?.agg ?? 'count') === 'count' ? '计数无需字段' : '请选择数值字段'
                        "
                        data-testid="chart-config-x-field"
                        @update:model-value="(value: string) => onXFieldChange(value)"
                      >
                        <el-option
                          v-for="field in metricFieldOptions()"
                          :key="field.name"
                          :label="`${field.label}（${field.name}）`"
                          :value="field.name"
                        />
                      </el-select>
                    </el-form-item>
                  </template>
                  <div v-if="selectedChart.type === 'gauge'" class="gauge-range">
                    <el-form-item label="最小值">
                      <el-input
                        :model-value="String(selectedChart.gauge?.min ?? 0)"
                        type="number"
                        data-testid="chart-config-gauge-min"
                        @update:model-value="(value: string) => onGaugeInput('min', value)"
                      />
                    </el-form-item>
                    <el-form-item label="最大值">
                      <el-input
                        :model-value="String(selectedChart.gauge?.max ?? 100)"
                        type="number"
                        data-testid="chart-config-gauge-max"
                        @update:model-value="(value: string) => onGaugeInput('max', value)"
                      />
                    </el-form-item>
                  </div>
                  <el-form-item v-if="selectedChart.type === 'radar'" label="指标上限（留空自适应）">
                    <el-input
                      :model-value="
                        selectedChart.radar?.max === null || selectedChart.radar?.max === undefined
                          ? ''
                          : String(selectedChart.radar.max)
                      "
                      type="number"
                      placeholder="留空按数据最大值"
                      data-testid="chart-config-radar-max"
                      @update:model-value="(value: string) => onRadarMaxInput(value)"
                    />
                  </el-form-item>

                  <DashboardFilterEditor
                    :model-value="selectedChart.filters"
                    :fields="filterFields()"
                    @update:model-value="onChartFiltersChange"
                    @change="markPreviewDirty"
                  />

                  <template v-if="supportsStyle(selectedChart.type)">
                    <div class="panel-section-head">
                      <span class="panel-section-title">样式配置</span>
                    </div>
                    <div class="style-grid">
                      <el-checkbox
                        v-if="selectedChart.type !== 'gauge'"
                        :model-value="currentStyle.showLegend"
                        data-testid="chart-style-show-legend"
                        @update:model-value="
                          (value: boolean | string | number) => onStyleChange('showLegend', Boolean(value))
                        "
                      >
                        显示图例
                      </el-checkbox>
                      <el-checkbox
                        v-if="selectedChart.type !== 'gauge'"
                        :model-value="currentStyle.showLabel"
                        data-testid="chart-style-show-label"
                        @update:model-value="
                          (value: boolean | string | number) => onStyleChange('showLabel', Boolean(value))
                        "
                      >
                        显示数值标签
                      </el-checkbox>
                      <el-checkbox
                        v-if="selectedChart.type === 'line' || selectedChart.type === 'area'"
                        :model-value="currentStyle.smooth"
                        data-testid="chart-style-smooth"
                        @update:model-value="
                          (value: boolean | string | number) => onStyleChange('smooth', Boolean(value))
                        "
                      >
                        平滑曲线
                      </el-checkbox>
                      <el-checkbox
                        v-if="selectedChart.type === 'pie'"
                        :model-value="currentStyle.doughnut"
                        data-testid="chart-style-doughnut"
                        @update:model-value="
                          (value: boolean | string | number) => onStyleChange('doughnut', Boolean(value))
                        "
                      >
                        环形图
                      </el-checkbox>
                    </div>
                  </template>
                </template>

                <div class="panel-actions">
                  <el-button
                    size="small"
                    type="primary"
                    plain
                    :loading="previews[selectedChart.id]?.loading ?? false"
                    data-testid="chart-config-preview"
                    @click="runPreview"
                  >
                    预览数据
                  </el-button>
                </div>
                <p v-if="previews[selectedChart.id]?.error" class="panel-error" data-testid="chart-preview-error">
                  {{ previews[selectedChart.id]?.error }}
                </p>
                <p v-else class="panel-hint">预览结果展示在左侧画布卡片中（未保存前仅本地预览）。</p>
              </template>
            </el-form>
          </template>
          <p v-else class="panel-hint" data-testid="chart-config-empty">点击画布中的图表卡片以配置数据源与筛选条件。</p>
        </aside>
      </div>
    </template>
  </div>
</template>

<style scoped>
.dashboard-designer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: 100%;
  min-height: 0;
  padding: 14px 16px 18px;
  box-sizing: border-box;
  user-select: text;
}

.designer-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
}

.designer-name {
  width: 260px;
}

.designer-loading,
.designer-load-error {
  padding: 12px;
  font-size: 13px;
  color: var(--lc-text-muted);
}

.designer-load-error {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--lc-danger-text);
  background: var(--lc-danger-bg);
  border: 1px solid var(--lc-danger-border);
  border-radius: var(--lc-radius-lg);
}

.designer-palette {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.palette-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--lc-text-3);
}

.palette-hint {
  margin-left: auto;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.designer-body {
  display: flex;
  gap: 12px;
  flex: 1;
  min-height: 0;
}

.designer-canvas {
  position: relative;
  flex: 1;
  min-width: 0;
  overflow: auto;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface-sunken);
}

.canvas-empty {
  padding: 28px 16px;
  font-size: 13px;
  color: var(--lc-text-muted);
  text-align: center;
}

.chart-card {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
  box-shadow: var(--lc-shadow-sm);
  cursor: pointer;
}

.chart-card.is-selected {
  border-color: var(--lc-signal);
  box-shadow: 0 0 0 2px var(--lc-signal-ring);
}

.chart-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: var(--lc-surface-raised);
  border-bottom: 1px solid var(--lc-border);
  cursor: move;
}

.chart-card-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  color: var(--lc-text);
}

.chart-card-type {
  flex: none;
  font-size: 11px;
  color: var(--lc-text-muted);
}

.chart-card-close {
  flex: none;
  padding: 0 2px;
  border: none;
  background: transparent;
  font-size: 15px;
  line-height: 1;
  color: var(--lc-text-muted);
  cursor: pointer;
}

.chart-card-close:hover {
  color: var(--lc-danger);
}

.chart-card-body {
  flex: 1;
  min-height: 0;
  padding: 6px 8px 8px;
}

.designer-panel {
  flex: none;
  width: 320px;
  overflow: auto;
  padding: 12px;
  box-sizing: border-box;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.panel-title {
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.panel-control {
  width: 100%;
}

.panel-hint {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-text-muted);
}

.panel-error {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-danger);
}

.panel-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 10px 0 6px;
}

.panel-section-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--lc-text-3);
}

.card-metric-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  margin-bottom: 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
}

.card-metric-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 2px;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.gauge-range {
  display: flex;
  gap: 8px;
}

.gauge-range :deep(.el-form-item) {
  flex: 1;
  min-width: 0;
}

.custom-source-row {
  display: flex;
  gap: 8px;
}

.custom-source-row :deep(.el-form-item) {
  flex: 1;
  min-width: 0;
}

.style-grid {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.panel-actions {
  margin-top: 10px;
}
</style>

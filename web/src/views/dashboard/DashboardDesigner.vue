<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { GridItem, GridLayout } from 'grid-layout-plus';
import { createDashboard, fetchDashboardOptions, previewDashboardChart, updateDashboard } from '@/api/dashboards';
import { ApiError } from '@/api/http';
import type {
  DashboardChart,
  DashboardChartData,
  DashboardChartType,
  DashboardFormOption,
  DashboardItem,
  DashboardMetricAgg,
  FormField,
  ViewFilter,
  ViewFilterOperator,
} from '@/types/api';
import { OPTION_FIELD_TYPES } from '../form/form-schema';
import { OPERATOR_LABELS, isListOperator, isValuelessOperator, operatorsForFieldType } from '../view/view-rules';
import DashboardChartView from './DashboardChart.vue';
import {
  CHART_TYPES,
  CHART_TYPE_LABELS,
  DASHBOARD_GRID_COLS,
  METRIC_AGGS,
  METRIC_AGG_LABELS,
  chartDisplayTitle,
  dimensionFields,
  filterableFields,
  numericFields,
} from './dashboard-rules';

/**
 * 看板设计器：基于 grid-layout-plus 的 12 列网格画布，添加并拖拽/调整图表卡片（指标卡/柱状图/折线图/饼图）；
 * 每个图表配置数据源（绑定的表单、维度字段、指标 count/sum/avg/max/min + 字段、可选结构化筛选条件）并可预览数据；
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

function cloneCharts(source: DashboardChart[]): DashboardChart[] {
  return JSON.parse(JSON.stringify(source)) as DashboardChart[];
}

function toLayoutItem(chart: DashboardChart): LayoutItem {
  return { i: chart.id, x: chart.layout.x, y: chart.layout.y, w: chart.layout.w, h: chart.layout.h };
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

const selectedChart = computed<DashboardChart | null>(
  () => charts.value.find((chart) => chart.id === selectedId.value) ?? null,
);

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
  const chart: DashboardChart = {
    id: nextChartId(),
    type,
    title: '',
    layout: { x: 0, y, w: type === 'metric' ? 4 : 6, h: type === 'metric' ? 3 : 4 },
    formId: formOptions.value[0]?.id ?? 0,
    dimension: null,
    metric: { agg: 'count', field: null },
    filters: [],
  };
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
  chart.metric = { agg: 'count', field: null };
  chart.filters = [];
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
  chart.metric = { agg: chart.metric.agg, field: field === '' ? null : field };
  touchPreview(chart);
}

// ---------- 筛选条件编辑 ----------

function addFilter(): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  const field = filterFields()[0];
  const operator = field ? operatorsForFieldType(field.type)[0] : 'eq';
  const value = isValuelessOperator(operator)
    ? null
    : isListOperator(operator)
      ? []
      : operator === 'between'
        ? ['', '']
        : field?.type === 'switch'
          ? false
          : '';
  chart.filters.push({ field: field?.name ?? '', operator, value });
  touchPreview(chart);
}

function removeFilter(index: number): void {
  const chart = selectedChart.value;
  if (!chart) {
    return;
  }
  chart.filters.splice(index, 1);
  touchPreview(chart);
}

function filterFieldOf(filter: ViewFilter): FormField | undefined {
  return fieldsOf().find((field) => field.name === filter.field);
}

function filterOperators(filter: ViewFilter): ViewFilterOperator[] {
  return operatorsForFieldType(filterFieldOf(filter)?.type);
}

function resetFilterValue(filter: ViewFilter): unknown {
  if (isValuelessOperator(filter.operator)) {
    return null;
  }
  if (isListOperator(filter.operator)) {
    return [];
  }
  if (filter.operator === 'between') {
    return ['', ''];
  }
  const field = filterFieldOf(filter);
  return field?.type === 'switch' ? false : '';
}

function onFilterFieldChange(filter: ViewFilter, fieldName: string): void {
  filter.field = fieldName;
  const field = filterFieldOf(filter);
  const operators = operatorsForFieldType(field?.type);
  if (!operators.includes(filter.operator)) {
    filter.operator = operators[0] ?? 'eq';
  }
  filter.value = resetFilterValue(filter);
  if (selectedChart.value) {
    touchPreview(selectedChart.value);
  }
}

function onFilterOperatorChange(filter: ViewFilter, operator: ViewFilterOperator): void {
  filter.operator = operator;
  filter.value = resetFilterValue(filter);
  if (selectedChart.value) {
    touchPreview(selectedChart.value);
  }
}

function filterScalarText(filter: ViewFilter): string {
  if (Array.isArray(filter.value)) {
    return '';
  }
  return filter.value === null || filter.value === undefined ? '' : String(filter.value);
}

function onFilterScalarInput(filter: ViewFilter, raw: string): void {
  const field = filterFieldOf(filter);
  filter.value = field?.type === 'switch' ? raw === 'true' : raw;
  if (selectedChart.value) {
    touchPreview(selectedChart.value);
  }
}

function filterBetweenText(filter: ViewFilter, index: 0 | 1): string {
  if (!Array.isArray(filter.value)) {
    return '';
  }
  const item = (filter.value as unknown[])[index];
  return item === null || item === undefined ? '' : String(item);
}

function onFilterBetweenInput(filter: ViewFilter, index: 0 | 1, raw: string): void {
  const current = Array.isArray(filter.value) ? [...(filter.value as unknown[])] : ['', ''];
  current[index] = raw;
  filter.value = current;
  if (selectedChart.value) {
    touchPreview(selectedChart.value);
  }
}

function isOptionField(filter: ViewFilter): boolean {
  const type = filterFieldOf(filter)?.type;
  return type !== undefined && OPTION_FIELD_TYPES.includes(type);
}

function filterListValues(filter: ViewFilter): string[] {
  if (!Array.isArray(filter.value)) {
    return [];
  }
  return (filter.value as unknown[]).map((item) => (item === null || item === undefined ? '' : String(item)));
}

function onFilterListInput(filter: ViewFilter, values: string[]): void {
  filter.value = values;
  if (selectedChart.value) {
    touchPreview(selectedChart.value);
  }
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
      formId: chart.formId > 0 ? chart.formId : null,
      dimension: chart.dimension,
      metric: { agg: chart.metric.agg, field: chart.metric.field },
      filters: chart.filters.map((filter) => ({
        field: filter.field,
        operator: filter.operator,
        value: filter.value,
      })),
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
        <span class="palette-hint">拖拽卡片标题栏移动、拖拽右下角调整大小；点击卡片配置数据源与筛选条件</span>
      </div>

      <div class="designer-body">
        <div class="designer-canvas" data-testid="dashboard-canvas">
          <div v-if="charts.length === 0" class="canvas-empty" data-testid="dashboard-canvas-empty">
            暂无图表，点击上方「添加图表」创建指标卡、柱状图、折线图或饼图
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
            <h3 class="panel-title">图表配置</h3>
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
              <el-form-item label="数据源表单" required>
                <el-select
                  :model-value="selectedChart.formId > 0 ? selectedChart.formId : null"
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
              <el-form-item
                :label="selectedChart.type === 'metric' ? '维度字段（可选）' : '维度字段'"
                :required="selectedChart.type !== 'metric'"
              >
                <el-select
                  :model-value="selectedChart.dimension ?? ''"
                  class="panel-control"
                  :placeholder="selectedChart.type === 'metric' ? '无维度（返回单值）' : '请选择维度字段'"
                  data-testid="chart-config-dimension"
                  @update:model-value="(value: string) => onDimensionChange(value)"
                >
                  <el-option v-if="selectedChart.type === 'metric'" label="无维度（单值）" value="" />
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
                  :model-value="selectedChart.metric.agg"
                  class="panel-control"
                  data-testid="chart-config-agg"
                  @update:model-value="(value: DashboardMetricAgg) => onAggChange(value)"
                >
                  <el-option v-for="agg in METRIC_AGGS" :key="agg" :label="METRIC_AGG_LABELS[agg]" :value="agg" />
                </el-select>
              </el-form-item>
              <el-form-item label="指标字段" :required="selectedChart.metric.agg !== 'count'">
                <el-select
                  :model-value="selectedChart.metric.field ?? ''"
                  class="panel-control"
                  :disabled="selectedChart.metric.agg === 'count'"
                  :placeholder="selectedChart.metric.agg === 'count' ? '计数无需字段' : '请选择数值字段'"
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

              <div class="panel-section-head">
                <span class="panel-section-title">筛选条件（多条件 AND）</span>
                <el-button
                  size="small"
                  link
                  type="primary"
                  :disabled="filterFields().length === 0"
                  data-testid="chart-filter-add"
                  @click="addFilter"
                >
                  添加筛选
                </el-button>
              </div>
              <p v-if="selectedChart.filters.length === 0" class="panel-hint">
                未设置筛选条件，统计该表单全部未删除记录。
              </p>
              <div
                v-for="(filter, index) in selectedChart.filters"
                :key="index"
                class="filter-row"
                data-testid="chart-filter-row"
              >
                <div class="filter-row-head">
                  <span class="filter-row-index">条件 {{ index + 1 }}</span>
                  <el-button
                    size="small"
                    link
                    type="danger"
                    data-testid="chart-filter-remove"
                    @click="removeFilter(index)"
                  >
                    移除
                  </el-button>
                </div>
                <el-select
                  :model-value="filter.field"
                  size="small"
                  class="panel-control"
                  placeholder="筛选字段"
                  data-testid="chart-filter-field"
                  @update:model-value="(value: string) => onFilterFieldChange(filter, value)"
                >
                  <el-option
                    v-for="field in filterFields()"
                    :key="field.name"
                    :label="`${field.label}（${field.name}）`"
                    :value="field.name"
                  />
                </el-select>
                <el-select
                  :model-value="filter.operator"
                  size="small"
                  class="panel-control"
                  data-testid="chart-filter-operator"
                  @update:model-value="(value: ViewFilterOperator) => onFilterOperatorChange(filter, value)"
                >
                  <el-option
                    v-for="operator in filterOperators(filter)"
                    :key="operator"
                    :label="OPERATOR_LABELS[operator]"
                    :value="operator"
                  />
                </el-select>
                <span
                  v-if="isValuelessOperator(filter.operator)"
                  class="filter-no-value"
                  data-testid="chart-filter-no-value"
                >
                  无需填写
                </span>
                <template v-else-if="isListOperator(filter.operator)">
                  <el-select
                    :model-value="filterListValues(filter)"
                    multiple
                    filterable
                    :allow-create="!isOptionField(filter)"
                    default-first-option
                    size="small"
                    class="panel-control"
                    placeholder="选择或输入后回车添加"
                    data-testid="chart-filter-value-list"
                    @update:model-value="(value: string[]) => onFilterListInput(filter, value)"
                  >
                    <el-option
                      v-for="option in filterFieldOf(filter)?.options ?? []"
                      :key="option.value"
                      :label="option.label"
                      :value="option.value"
                    />
                  </el-select>
                </template>
                <template v-else-if="filter.operator === 'between'">
                  <div class="filter-between">
                    <el-input
                      :model-value="filterBetweenText(filter, 0)"
                      size="small"
                      placeholder="起始值"
                      data-testid="chart-filter-value-start"
                      @update:model-value="(value: string) => onFilterBetweenInput(filter, 0, value)"
                    />
                    <el-input
                      :model-value="filterBetweenText(filter, 1)"
                      size="small"
                      placeholder="结束值"
                      data-testid="chart-filter-value-end"
                      @update:model-value="(value: string) => onFilterBetweenInput(filter, 1, value)"
                    />
                  </div>
                </template>
                <el-select
                  v-else-if="filterFieldOf(filter)?.type === 'switch'"
                  :model-value="filter.value === true ? 'true' : 'false'"
                  size="small"
                  class="panel-control"
                  data-testid="chart-filter-value"
                  @update:model-value="(value: string) => onFilterScalarInput(filter, value)"
                >
                  <el-option label="是" value="true" />
                  <el-option label="否" value="false" />
                </el-select>
                <el-select
                  v-else-if="isOptionField(filter)"
                  :model-value="filterScalarText(filter)"
                  size="small"
                  class="panel-control"
                  placeholder="选择筛选值"
                  data-testid="chart-filter-value"
                  @update:model-value="(value: string) => onFilterScalarInput(filter, value)"
                >
                  <el-option
                    v-for="option in filterFieldOf(filter)?.options ?? []"
                    :key="option.value"
                    :label="option.label"
                    :value="option.value"
                  />
                </el-select>
                <el-input
                  v-else
                  :model-value="filterScalarText(filter)"
                  size="small"
                  placeholder="筛选值"
                  data-testid="chart-filter-value"
                  @update:model-value="(value: string) => onFilterScalarInput(filter, value)"
                />
              </div>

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
  box-shadow: 0 0 0 2px rgba(245, 165, 36, 0.2);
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

.filter-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  margin-bottom: 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
}

.filter-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.filter-row-index {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.filter-between {
  display: flex;
  gap: 6px;
}

.panel-actions {
  margin-top: 10px;
}
</style>

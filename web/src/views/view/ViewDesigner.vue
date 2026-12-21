<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { fetchButtonDefinitions } from '@/api/buttons';
import { ApiError } from '@/api/http';
import { createView, fetchViewButtonOptions, fetchViewOptions, updateView } from '@/api/views';
import { BUTTON_EVENT_CONFIGS, EventConfigDialog, type EventConfigDefinition } from '@/components/event-config';
import type {
  ButtonItem,
  FormField,
  ViewApiConfig,
  ViewButtonConfig,
  ViewButtonPosition,
  ViewColumn,
  ViewColumnFormat,
  ViewControlType,
  ViewFilterOperator,
  ViewFormOption,
  ViewItem,
  ViewPayload,
  ViewSearchItem,
  ViewSelectionMode,
  ViewSourceType,
  ViewStandardButtonOption,
} from '@/types/api';
import { FIELD_TYPE_LABELS } from '../form/form-schema';
import {
  API_COLUMN_FORMATS,
  API_SEARCH_CONTROLS,
  CONTROL_LABELS,
  DEFAULT_API_TIMEOUT_MS,
  DEFAULT_VIEW_PAGE_SIZE,
  FORMAT_LABELS,
  OPERATOR_LABELS,
  SELECTION_MODE_LABELS,
  VIEW_API_METHODS,
  VIEW_BUTTON_POSITIONS,
  VIEW_BUTTON_POSITION_LABELS,
  VIEW_COLUMN_FORMATS,
  VIEW_CONTROL_TYPES,
  VIEW_FILTER_OPERATORS,
  VIEW_PAGE_SIZE_OPTIONS,
  VIEW_SELECTION_MODES,
  VIEW_SOURCE_LABELS,
  VIEW_SOURCE_TYPES,
  buildFieldGroups,
  defaultControlForField,
  isValuelessOperator,
  operatorsForFieldType,
  tableFieldGroup,
  type ViewFieldOptionGroup,
} from './view-rules';

interface JoinDraft {
  alias: string;
  formId: number | null;
  leftField: string;
  rightField: string;
}

/**
 * 视图设计器：配置数据源类型（单个表单 / 组合多个表单 / 自定义 API）、列、顶部搜索项与分页大小。
 * - 单个表单：列与搜索项取表单字段；
 * - 组合多个表单：以主表单为数据主体，主表单关联表单字段自动带出被关联表单字段（只读，合成名 relation.target）；
 * - 自定义 API：配置 URL/方法/请求头/查询参数映射/响应 JSON Path，列与搜索项为字段键与查询参数映射。
 */
const props = defineProps<{
  view: ViewItem | null;
}>();

const emit = defineEmits<{
  saved: [];
  cancel: [];
}>();

const loading = ref(true);
const loadError = ref('');
const saving = ref(false);
const errorMessage = ref('');

const formOptions = ref<ViewFormOption[]>([]);
const buttonCatalog = ref<ButtonItem[]>([]);
const buttonOptions = ref<ViewStandardButtonOption[]>([]);
const viewName = ref('');
const sourceType = ref<ViewSourceType>('single');
const formId = ref<number | null>(null);
const apiConfig = ref<ViewApiConfig>(emptyApiConfig());
const pageSize = ref<number>(DEFAULT_VIEW_PAGE_SIZE);
const selectionMode = ref<ViewSelectionMode>('multi');
const joins = ref<JoinDraft[]>([]);
const columns = ref<ViewColumn[]>([]);
const searchItems = ref<ViewSearchItem[]>([]);
const buttons = ref<ViewButtonConfig[]>([]);
const buttonToAdd = ref<string | null>(null);
const buttonEventDefinitions: EventConfigDefinition[] = [...BUTTON_EVENT_CONFIGS];
const eventDialogVisible = ref(false);
const eventDialogButtonIndex = ref<number | null>(null);
const pendingColumnField = ref('');
const apiColumnField = ref('');

function emptyApiConfig(): ViewApiConfig {
  return {
    url: '',
    method: 'GET',
    headers: [],
    pageParam: 'page',
    pageSizeParam: 'pageSize',
    listPath: '',
    totalPath: null,
    timeoutMs: DEFAULT_API_TIMEOUT_MS,
  };
}

const isEditing = computed(() => Boolean(props.view));
const isApi = computed(() => sourceType.value === 'api');

const currentForm = computed<ViewFormOption | null>(
  () => formOptions.value.find((form) => form.id === formId.value) ?? null,
);

/** 列字段 / 搜索项字段下拉分组：主表 + 显式关联别名（旧兼容：经关联表单字段自动 JOIN） */
const fieldGroups = computed<ViewFieldOptionGroup[]>(() =>
  buildFieldGroups({
    sourceType: sourceType.value,
    mainForm: currentForm.value,
    joins: joins.value,
    forms: formOptions.value,
  }),
);

/** 当前数据源可配置的全部字段：主表 + 被关联表各分组的全量字段（业务字段/派生显示字段/系统字段） */
const addressableFields = computed<FormField[]>(() => fieldGroups.value.flatMap((group) => group.fields));

const fieldMap = computed<Record<string, FormField>>(() => {
  const map: Record<string, FormField> = {};
  for (const field of addressableFields.value) {
    map[field.name] = field;
  }
  return map;
});

function formOptionOf(id: number | null): ViewFormOption | null {
  return formOptions.value.find((form) => form.id === id) ?? null;
}

/** 关联关系的连接列候选项：业务字段 + 系统字段（物理列；不含派生显示字段与子表单） */
function joinKeyFields(fields: FormField[] | undefined): FormField[] {
  if (!fields) {
    return [];
  }
  const group = tableFieldGroup(fields);
  return [...group.base, ...group.system];
}

function leftJoinKeyFields(): FormField[] {
  return joinKeyFields(currentForm.value?.fields);
}

function rightJoinKeyFields(join: JoinDraft): FormField[] {
  return joinKeyFields(formOptionOf(join.formId)?.fields);
}

function addJoin(): void {
  const used = new Set(joins.value.map((item) => item.alias));
  let index = joins.value.length + 1;
  while (used.has(`join${index}`)) {
    index += 1;
  }
  joins.value.push({ alias: `join${index}`, formId: null, leftField: '', rightField: '' });
}

function removeJoin(index: number): void {
  joins.value.splice(index, 1);
}

function handleJoinFormChange(join: JoinDraft): void {
  join.rightField = '';
}

const availableButtons = computed<ViewStandardButtonOption[]>(() => {
  const usedActions = new Set(
    buttons.value.map((config) => config.action).filter((action): action is string => !!action),
  );
  const usedIds = new Set(buttons.value.map((config) => config.buttonId));
  return buttonOptions.value.filter((option) => !usedActions.has(option.action) && !usedIds.has(option.buttonId));
});

function standardOptionOf(config: ViewButtonConfig): ViewStandardButtonOption | undefined {
  return config.action ? buttonOptions.value.find((option) => option.action === config.action) : undefined;
}

function buttonDefinitionOf(buttonId: number): ButtonItem | undefined {
  return buttonCatalog.value.find((button) => button.id === buttonId);
}

function buttonConfigLabelOf(config: ViewButtonConfig): string {
  return (
    config.label ||
    standardOptionOf(config)?.name ||
    buttonDefinitionOf(config.buttonId)?.name ||
    (config.key ? '自定义按钮' : `按钮 #${config.buttonId}`)
  );
}

function buttonConfigNameOf(config: ViewButtonConfig): string {
  if (isInlineCustomButton(config)) {
    return '请输入按钮名称';
  }
  return standardOptionOf(config)?.name || buttonDefinitionOf(config.buttonId)?.name || '默认名称';
}

function buttonConfigIconOf(config: ViewButtonConfig): string {
  if (isInlineCustomButton(config)) {
    return 'Element 图标名';
  }
  return standardOptionOf(config)?.icon || buttonDefinitionOf(config.buttonId)?.icon || '默认图标';
}

function buttonConfigCodeOf(config: ViewButtonConfig): string {
  if (config.action) {
    return `action:${config.action}`;
  }
  if (config.key) {
    // 内联自定义按钮的内部定义码（custom:view:<viewId>:<key>）不属于对外契约，展示清晰文案与按钮键
    return `自定义按钮（${config.key}）`;
  }
  return buttonDefinitionOf(config.buttonId)?.code ?? `#${config.buttonId}`;
}

/** 内联自定义按钮：随视图保存，带视图内唯一按钮键（权限码 menu:<menuId>:custom:<key>） */
function isInlineCustomButton(config: ViewButtonConfig): boolean {
  return config.action === null && Boolean(config.key);
}

/** 旧全局按钮目录自定义按钮兼容项（只读兼容，启动迁移后会被转换为内联自定义按钮） */
function isLegacyCustomButton(config: ViewButtonConfig): boolean {
  return config.action === null && !config.key;
}

const eventDialogButtonLabel = computed(() => {
  const index = eventDialogButtonIndex.value;
  const config = index === null ? undefined : buttons.value[index];
  return config ? buttonConfigLabelOf(config) : '';
});

const eventDialogValue = computed<Record<string, string>>(() => {
  const index = eventDialogButtonIndex.value;
  const config = index === null ? undefined : buttons.value[index];
  return { ...(config?.events ?? {}) };
});

function initButtons(options: ViewStandardButtonOption[]): void {
  if (props.view) {
    buttons.value = [...props.view.buttons]
      .sort((a, b) => a.sort - b.sort)
      .map((config) => ({
        ...config,
        action: config.action ?? null,
        templateUrl: config.templateUrl ?? '',
        events: config.action === null && config.key ? { ...(config.events ?? {}) } : config.events,
      }));
    return;
  }
  const defaults: ViewButtonConfig[] = [];
  let sort = 10;
  for (const option of options.filter((item) => item.default)) {
    defaults.push({
      action: option.action,
      buttonId: option.buttonId,
      label: '',
      icon: '',
      position: option.position,
      visible: true,
      sort,
      templateUrl: '',
    });
    sort += 10;
  }
  buttons.value = defaults;
}

/** 生成视图内唯一的新自定义按钮键（custom1、custom2…，与已有键不冲突） */
function nextCustomButtonKey(): string {
  const used = new Set(buttons.value.map((config) => config.key).filter((key): key is string => Boolean(key)));
  let index = 1;
  while (used.has(`custom${index}`)) {
    index += 1;
  }
  return `custom${index}`;
}

/** 新增内联自定义按钮（名称/图标/位置/事件配置随视图保存，无需全局按钮目录） */
function addCustomButtonConfig(): void {
  buttons.value.push({
    action: null,
    buttonId: 0,
    key: nextCustomButtonKey(),
    label: '自定义按钮',
    icon: '',
    position: 'toolbar',
    visible: true,
    sort: (buttons.value.length + 1) * 10,
    templateUrl: '',
    events: {},
  });
}

function openEventConfig(index: number): void {
  eventDialogButtonIndex.value = index;
  eventDialogVisible.value = true;
}

function handleEventConfigSave(events: Record<string, string>): void {
  const index = eventDialogButtonIndex.value;
  if (index === null) {
    return;
  }
  const config = buttons.value[index];
  if (!config || !isInlineCustomButton(config)) {
    return;
  }
  config.events = { ...events };
}

function addButtonConfig(action: string | null): void {
  buttonToAdd.value = null;
  if (!action || buttons.value.some((config) => config.action === action)) {
    return;
  }
  const option = buttonOptions.value.find((item) => item.action === action);
  if (!option || buttons.value.some((config) => config.buttonId === option.buttonId)) {
    return;
  }
  buttons.value.push({
    action: option.action,
    buttonId: option.buttonId,
    label: '',
    icon: '',
    position: option.position,
    visible: true,
    sort: (buttons.value.length + 1) * 10,
    templateUrl: '',
  });
}

function removeButtonConfig(index: number): void {
  buttons.value.splice(index, 1);
}

function moveButtonConfig(index: number, delta: number): void {
  const target = index + delta;
  if (target < 0 || target >= buttons.value.length) {
    return;
  }
  const list = [...buttons.value];
  const [moved] = list.splice(index, 1);
  list.splice(target, 0, moved);
  buttons.value = list;
}

function buildButtonsPayload(): ViewButtonConfig[] {
  return buttons.value.map((config, index) => {
    if (config.action === null && config.key) {
      return {
        action: null,
        buttonId: 0,
        key: config.key,
        label: config.label.trim(),
        icon: config.icon.trim(),
        position: config.position,
        visible: config.visible,
        sort: (index + 1) * 10,
        templateUrl: '',
        events: { ...(config.events ?? {}) },
      };
    }
    return {
      action: config.action,
      buttonId: config.buttonId,
      label: config.label.trim(),
      icon: config.icon.trim(),
      position: config.position,
      visible: config.visible,
      sort: (index + 1) * 10,
      templateUrl: config.action === 'importTemplate' ? config.templateUrl.trim() : '',
    };
  });
}

function fieldOf(name: string): FormField | undefined {
  return fieldMap.value[name];
}

function fieldLabel(name: string): string {
  const field = fieldOf(name);
  return field ? field.label : name;
}

function fieldTypeHint(name: string): string {
  const field = fieldOf(name);
  return field ? (FIELD_TYPE_LABELS[field.type] ?? field.type) : '已不存在';
}

/** 默认列配置：表单未隐藏字段按字段顺序全部显示，标题取字段标签 */
function defaultColumnsFor(fields: FormField[]): ViewColumn[] {
  return fields
    .filter((field) => !field.hidden)
    .map((field, index) => ({
      field: field.name,
      title: field.label,
      visible: true,
      order: index,
      width: null,
      format: 'none' as ViewColumnFormat,
      dateFormat: null,
    }));
}

function normalizeOrders(): void {
  columns.value.forEach((column, index) => {
    column.order = index;
  });
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const [options, catalog, standardButtons] = await Promise.all([
      fetchViewOptions(),
      fetchButtonDefinitions(),
      fetchViewButtonOptions(),
    ]);
    formOptions.value = options;
    buttonCatalog.value = catalog;
    buttonOptions.value = standardButtons;
    if (props.view) {
      viewName.value = props.view.name;
      sourceType.value = props.view.sourceType ?? 'single';
      formId.value = props.view.formId;
      pageSize.value = props.view.pageSize;
      selectionMode.value = props.view.selectionMode ?? 'multi';
      joins.value = (props.view.joins ?? []).map((join) => ({ ...join }));
      columns.value = [...props.view.columns].sort((a, b) => a.order - b.order).map((column) => ({ ...column }));
      searchItems.value = props.view.searchItems.map((item) => ({ ...item }));
      apiConfig.value = props.view.apiConfig
        ? {
            ...props.view.apiConfig,
            headers: props.view.apiConfig.headers.map((header) => ({ ...header })),
          }
        : emptyApiConfig();
      normalizeOrders();
    } else {
      viewName.value = '';
      sourceType.value = 'single';
      formId.value = null;
      apiConfig.value = emptyApiConfig();
      pageSize.value = DEFAULT_VIEW_PAGE_SIZE;
      selectionMode.value = 'multi';
      joins.value = [];
      columns.value = [];
      searchItems.value = [];
    }
    initButtons(standardButtons);
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '视图配置加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

/** 切换数据源类型：重置列与搜索项与关联关系（组合视图沿用已选主表单，自定义 API 清空表单） */
function handleSourceTypeChange(): void {
  errorMessage.value = '';
  pendingColumnField.value = '';
  apiColumnField.value = '';
  joins.value = [];
  if (sourceType.value === 'api') {
    formId.value = null;
    columns.value = [];
    searchItems.value = [];
    return;
  }
  columns.value = defaultColumnsFor(currentForm.value?.fields ?? []);
  searchItems.value = [];
}

/** 切换数据源表单：按新表单字段重置列、搜索项与关联关系 */
function handleFormChange(): void {
  columns.value = defaultColumnsFor(currentForm.value?.fields ?? []);
  searchItems.value = [];
  joins.value = [];
  pendingColumnField.value = '';
  errorMessage.value = '';
}

function addColumn(): void {
  const fieldName = pendingColumnField.value;
  const field = fieldOf(fieldName);
  if (!field) {
    return;
  }
  columns.value.push({
    field: field.name,
    title: field.label,
    visible: true,
    order: columns.value.length,
    width: null,
    format: 'none',
    dateFormat: null,
  });
  pendingColumnField.value = '';
  normalizeOrders();
}

/** 自定义 API 数据源：按响应字段键添加列 */
function addApiColumn(): void {
  const fieldName = apiColumnField.value.trim();
  if (!fieldName || columns.value.some((column) => column.field === fieldName)) {
    return;
  }
  columns.value.push({
    field: fieldName,
    title: fieldName,
    visible: true,
    order: columns.value.length,
    width: null,
    format: 'none',
    dateFormat: null,
  });
  apiColumnField.value = '';
  normalizeOrders();
}

function addApiHeader(): void {
  apiConfig.value.headers.push({ name: '', value: '' });
}

function removeApiHeader(index: number): void {
  apiConfig.value.headers.splice(index, 1);
}

function removeColumn(index: number): void {
  columns.value.splice(index, 1);
  normalizeOrders();
}

function moveColumn(index: number, delta: number): void {
  const target = index + delta;
  if (target < 0 || target >= columns.value.length) {
    return;
  }
  const [moved] = columns.value.splice(index, 1);
  columns.value.splice(target, 0, moved);
  normalizeOrders();
}

function handleFormatChange(column: ViewColumn): void {
  if (column.format !== 'date') {
    column.dateFormat = null;
  }
}

function operatorOptionsForField(fieldName: string): ViewFilterOperator[] {
  return operatorsForFieldType(fieldOf(fieldName)?.type);
}

function addSearchItem(): void {
  if (isApi.value) {
    searchItems.value.push({ field: '', operator: 'contains', control: 'input', label: '', param: '' });
    return;
  }
  const fields = addressableFields.value;
  if (fields.length === 0) {
    errorMessage.value = '请先选择数据源表单';
    return;
  }
  const used = new Set(searchItems.value.map((item) => `${item.field}:${item.operator}`));
  const field =
    fields.find((candidate) =>
      operatorOptionsForField(candidate.name).some((operator) => !used.has(`${candidate.name}:${operator}`)),
    ) ?? fields[0];
  const operator = operatorOptionsForField(field.name)[0];
  searchItems.value.push({ field: field.name, operator, control: defaultControlForField(field) });
}

function removeSearchItem(index: number): void {
  searchItems.value.splice(index, 1);
}

/** 搜索项字段变化：运算符不在新字段类型白名单时回退为第一个可用运算符，控件回退为新字段的默认组件控件 */
function handleSearchFieldChange(item: ViewSearchItem): void {
  const field = fieldOf(item.field);
  const allowed = operatorsForFieldType(field?.type);
  if (!allowed.includes(item.operator)) {
    item.operator = allowed[0];
  }
  item.control = defaultControlForField(field);
}

function buildColumnsPayload(): ViewColumn[] {
  return columns.value.map((column, index) => ({
    field: column.field.trim(),
    title: column.title.trim(),
    visible: column.visible,
    order: index,
    width: typeof column.width === 'number' && Number.isFinite(column.width) ? column.width : null,
    format: column.format,
    dateFormat: column.format === 'date' ? column.dateFormat?.trim() || null : null,
  }));
}

function buildApiConfigPayload(): ViewApiConfig {
  return {
    url: apiConfig.value.url.trim(),
    method: apiConfig.value.method,
    headers: apiConfig.value.headers
      .filter((header) => header.name.trim() !== '' || header.value.trim() !== '')
      .map((header) => ({ name: header.name.trim(), value: header.value.trim() })),
    pageParam: apiConfig.value.pageParam.trim(),
    pageSizeParam: apiConfig.value.pageSizeParam.trim(),
    listPath: apiConfig.value.listPath.trim(),
    totalPath: apiConfig.value.totalPath?.trim() || null,
    timeoutMs: apiConfig.value.timeoutMs,
  };
}

function buildPayload(): ViewPayload {
  const name = viewName.value.trim();
  const buttonPayload = buildButtonsPayload();
  if (isApi.value) {
    return {
      name,
      sourceType: 'api',
      apiConfig: buildApiConfigPayload(),
      selectionMode: selectionMode.value,
      columns: buildColumnsPayload(),
      searchItems: searchItems.value.map((item) => {
        const field = item.field.trim();
        return {
          field,
          operator: item.operator,
          control: item.control,
          label: item.label?.trim() || field,
          param: item.param?.trim() || field,
        };
      }),
      buttons: buttonPayload,
      pageSize: pageSize.value,
    };
  }
  return {
    name,
    sourceType: sourceType.value,
    formId: formId.value as number,
    joins:
      sourceType.value === 'join'
        ? joins.value.map((join) => ({
            alias: join.alias.trim(),
            formId: join.formId as number,
            leftField: join.leftField,
            rightField: join.rightField,
          }))
        : [],
    selectionMode: selectionMode.value,
    columns: buildColumnsPayload(),
    searchItems: searchItems.value.map((item) => ({
      field: item.field.trim(),
      operator: item.operator,
      control: item.control,
    })),
    buttons: buttonPayload,
    pageSize: pageSize.value,
  };
}

async function handleSave(): Promise<void> {
  if (saving.value) {
    return;
  }
  errorMessage.value = '';
  if (!viewName.value.trim()) {
    errorMessage.value = '请输入视图名称';
    return;
  }
  if (isApi.value) {
    if (!apiConfig.value.url.trim()) {
      errorMessage.value = '请填写 API 地址';
      return;
    }
    if (!apiConfig.value.listPath.trim()) {
      errorMessage.value = '请填写列表 JSON Path';
      return;
    }
    if (columns.value.some((column) => !column.field.trim())) {
      errorMessage.value = '请填写列字段名';
      return;
    }
    if (searchItems.value.some((item) => !item.field.trim())) {
      errorMessage.value = '请填写搜索项字段';
      return;
    }
  } else if (formId.value === null) {
    errorMessage.value = '请选择数据源表单';
    return;
  }
  if (buttons.value.some((config) => isInlineCustomButton(config) && !config.label.trim())) {
    errorMessage.value = '请输入自定义按钮名称';
    return;
  }
  saving.value = true;
  try {
    const payload = buildPayload();
    if (props.view) {
      await updateView(props.view.id, payload);
      ElMessage.success('视图已保存');
    } else {
      await createView(payload);
      ElMessage.success('视图已创建');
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
  <div class="view-designer" data-testid="view-designer">
    <header class="designer-header">
      <strong class="designer-title">{{ isEditing ? '编辑视图' : '新建视图' }}</strong>
      <div class="designer-actions">
        <el-button size="small" data-testid="designer-cancel-btn" @click="emit('cancel')">取消</el-button>
        <el-button size="small" type="primary" :loading="saving" data-testid="designer-save-btn" @click="handleSave">
          保存
        </el-button>
      </div>
    </header>

    <div v-if="loading" class="designer-loading" data-testid="designer-loading">加载中…</div>
    <div v-else-if="loadError" class="designer-load-error" data-testid="designer-load-error">
      <p>{{ loadError }}</p>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>
    <template v-else>
      <el-alert
        v-if="errorMessage"
        :title="errorMessage"
        type="error"
        show-icon
        :closable="false"
        class="designer-alert"
        data-testid="designer-error"
      />

      <section class="designer-section">
        <h4 class="section-title">基本信息</h4>
        <el-form label-width="100px" size="small" class="basic-form" @submit.prevent>
          <el-form-item label="视图名称" required>
            <el-input v-model="viewName" placeholder="请输入视图名称" maxlength="64" data-testid="view-designer-name" />
          </el-form-item>
          <el-form-item label="数据源类型" required>
            <el-select v-model="sourceType" data-testid="view-designer-source-type" @change="handleSourceTypeChange">
              <el-option
                v-for="type in VIEW_SOURCE_TYPES"
                :key="type"
                :label="VIEW_SOURCE_LABELS[type]"
                :value="type"
              />
            </el-select>
          </el-form-item>
          <el-form-item v-if="!isApi" :label="sourceType === 'join' ? '主表单' : '数据源'" required>
            <el-select
              v-model="formId"
              placeholder="请选择数据源表单"
              filterable
              data-testid="view-designer-form"
              @change="handleFormChange"
            >
              <el-option
                v-for="formItem in formOptions"
                :key="formItem.id"
                :label="formItem.name"
                :value="formItem.id"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="分页大小">
            <el-select v-model="pageSize" data-testid="view-designer-page-size">
              <el-option v-for="size in VIEW_PAGE_SIZE_OPTIONS" :key="size" :label="`${size} 条/页`" :value="size" />
            </el-select>
          </el-form-item>
          <el-form-item label="选择模式">
            <el-select v-model="selectionMode" data-testid="view-designer-selection-mode">
              <el-option
                v-for="mode in VIEW_SELECTION_MODES"
                :key="mode"
                :label="SELECTION_MODE_LABELS[mode]"
                :value="mode"
              />
            </el-select>
          </el-form-item>
        </el-form>
        <p v-if="sourceType === 'join'" class="section-hint" data-testid="join-hint">
          组合多个表单：可配置显式关联关系（主表字段 = 被关联表字段，LEFT JOIN，可多条），被关联表按别名寻址（如
          cust.customer_name）；未配置关联关系时沿用主表单关联表单字段自动 JOIN。
        </p>
      </section>

      <section v-if="sourceType === 'join'" class="designer-section" data-testid="designer-join-config">
        <h4 class="section-title">关联关系</h4>
        <p v-if="!currentForm" class="section-hint">请先选择主表单，选择后可配置关联关系。</p>
        <template v-else>
          <p v-if="joins.length === 0" class="section-hint" data-testid="join-empty-hint">
            未配置显式关联：沿用主表单关联表单字段自动 LEFT JOIN 被关联表单（relation.target 寻址）。
          </p>
          <div v-for="(join, index) in joins" :key="index" class="join-row" data-testid="join-row">
            <el-input
              v-model="join.alias"
              size="small"
              placeholder="别名，如 cust"
              maxlength="32"
              class="join-alias-input"
              data-testid="join-alias"
            />
            <el-select
              v-model="join.formId"
              size="small"
              placeholder="被关联表单"
              filterable
              class="join-form-select"
              data-testid="join-form"
              @change="handleJoinFormChange(join)"
            >
              <el-option v-for="item in formOptions" :key="item.id" :label="item.name" :value="item.id" />
            </el-select>
            <el-select
              v-model="join.leftField"
              size="small"
              placeholder="主表字段"
              filterable
              class="join-field-select"
              data-testid="join-left-field"
            >
              <el-option
                v-for="field in leftJoinKeyFields()"
                :key="field.name"
                :label="`${field.label}（${field.name}）`"
                :value="field.name"
              />
            </el-select>
            <span class="join-eq">=</span>
            <el-select
              v-model="join.rightField"
              size="small"
              :placeholder="join.formId ? '被关联表字段' : '请先选择被关联表单'"
              :disabled="!join.formId"
              filterable
              class="join-field-select"
              data-testid="join-right-field"
            >
              <el-option
                v-for="field in rightJoinKeyFields(join)"
                :key="field.name"
                :label="`${field.label}（${field.name}）`"
                :value="field.name"
              />
            </el-select>
            <el-button size="small" link type="danger" data-testid="join-remove-btn" @click="removeJoin(index)">
              移除
            </el-button>
          </div>
          <div class="add-row">
            <el-button size="small" data-testid="join-add-btn" @click="addJoin">添加关联关系</el-button>
          </div>
        </template>
      </section>

      <section v-if="isApi" class="designer-section" data-testid="designer-api-config">
        <h4 class="section-title">自定义 API 配置</h4>
        <el-form label-width="112px" size="small" class="basic-form" @submit.prevent>
          <el-form-item label="API 地址" required>
            <el-input
              v-model="apiConfig.url"
              placeholder="https://example.com/api/items"
              maxlength="2048"
              data-testid="api-url"
            />
          </el-form-item>
          <el-form-item label="请求方法">
            <el-select v-model="apiConfig.method" data-testid="api-method">
              <el-option v-for="method in VIEW_API_METHODS" :key="method" :label="method" :value="method" />
            </el-select>
          </el-form-item>
          <el-form-item label="页码参数名">
            <el-input v-model="apiConfig.pageParam" placeholder="page" maxlength="64" data-testid="api-page-param" />
          </el-form-item>
          <el-form-item label="分页大小参数名">
            <el-input
              v-model="apiConfig.pageSizeParam"
              placeholder="pageSize"
              maxlength="64"
              data-testid="api-page-size-param"
            />
          </el-form-item>
          <el-form-item label="列表 JSON Path" required>
            <el-input
              v-model="apiConfig.listPath"
              placeholder="data.list"
              maxlength="128"
              data-testid="api-list-path"
            />
          </el-form-item>
          <el-form-item label="总数 JSON Path">
            <el-input
              v-model="apiConfig.totalPath"
              placeholder="data.total（留空取列表长度）"
              maxlength="128"
              data-testid="api-total-path"
            />
          </el-form-item>
          <el-form-item label="超时(毫秒)">
            <el-input-number
              v-model="apiConfig.timeoutMs"
              :min="100"
              :max="30000"
              :step="500"
              :controls="false"
              data-testid="api-timeout"
            />
          </el-form-item>
        </el-form>
        <div class="api-headers">
          <div class="api-headers-head">
            <span class="section-sub-title">请求头</span>
            <el-button size="small" data-testid="api-header-add-btn" @click="addApiHeader">添加请求头</el-button>
          </div>
          <p v-if="apiConfig.headers.length === 0" class="section-hint">未配置请求头</p>
          <div v-for="(header, index) in apiConfig.headers" :key="index" class="api-header-row">
            <el-input
              v-model="header.name"
              size="small"
              placeholder="名称，如 X-Api-Key"
              data-testid="api-header-name"
            />
            <el-input v-model="header.value" size="small" placeholder="值" data-testid="api-header-value" />
            <el-button
              size="small"
              link
              type="danger"
              data-testid="api-header-remove-btn"
              @click="removeApiHeader(index)"
            >
              移除
            </el-button>
          </div>
        </div>
      </section>

      <section v-if="!isApi" class="designer-section">
        <h4 class="section-title">列配置</h4>
        <p v-if="!currentForm" class="section-hint">请先选择数据源表单，选择后可配置显示列。</p>
        <template v-else>
          <el-table :data="columns" size="small" border row-key="field" data-testid="designer-column-table">
            <el-table-column label="顺序" width="112" align="center">
              <template #default="{ $index }">
                <div class="order-cell">
                  <span class="order-index">{{ $index + 1 }}</span>
                  <el-button
                    size="small"
                    link
                    :disabled="$index === 0"
                    data-testid="column-move-up"
                    @click="moveColumn($index, -1)"
                  >
                    ↑
                  </el-button>
                  <el-button
                    size="small"
                    link
                    :disabled="$index === columns.length - 1"
                    data-testid="column-move-down"
                    @click="moveColumn($index, 1)"
                  >
                    ↓
                  </el-button>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="字段" min-width="150">
              <template #default="{ row }">
                <div class="field-cell" data-testid="column-field">
                  <span>{{ fieldLabel(row.field) }}</span>
                  <el-tag size="small" type="info" class="field-type-tag">{{ fieldTypeHint(row.field) }}</el-tag>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="列标题" width="150">
              <template #default="{ row }">
                <el-input v-model="row.title" size="small" placeholder="默认取字段标签" data-testid="column-title" />
              </template>
            </el-table-column>
            <el-table-column label="显示" width="70" align="center">
              <template #default="{ row }">
                <el-switch v-model="row.visible" size="small" data-testid="column-visible" />
              </template>
            </el-table-column>
            <el-table-column label="宽度(px)" width="110">
              <template #default="{ row }">
                <el-input-number
                  v-model="row.width"
                  :min="1"
                  :max="2000"
                  :controls="false"
                  :value-on-clear="null"
                  size="small"
                  placeholder="自动"
                  data-testid="column-width"
                />
              </template>
            </el-table-column>
            <el-table-column label="格式化" min-width="200">
              <template #default="{ row }">
                <div class="format-cell">
                  <el-select
                    v-model="row.format"
                    size="small"
                    class="format-select"
                    data-testid="column-format"
                    @change="handleFormatChange(row)"
                  >
                    <el-option
                      v-for="format in VIEW_COLUMN_FORMATS"
                      :key="format"
                      :label="FORMAT_LABELS[format]"
                      :value="format"
                    />
                  </el-select>
                  <el-input
                    v-if="row.format === 'date'"
                    v-model="row.dateFormat"
                    size="small"
                    class="date-format-input"
                    placeholder="YYYY-MM-DD"
                    maxlength="32"
                    data-testid="column-date-format"
                  />
                </div>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="70" align="center">
              <template #default="{ $index }">
                <el-button
                  size="small"
                  link
                  type="danger"
                  data-testid="column-remove-btn"
                  @click="removeColumn($index)"
                >
                  移除
                </el-button>
              </template>
            </el-table-column>
          </el-table>
          <div class="add-row">
            <el-select
              v-model="pendingColumnField"
              size="small"
              placeholder="选择要添加的字段"
              filterable
              class="add-field-select"
              data-testid="column-add-field"
            >
              <el-option-group v-for="group in fieldGroups" :key="group.key" :label="group.label">
                <el-option
                  v-for="field in group.fields.filter((item) => !columns.some((column) => column.field === item.name))"
                  :key="field.name"
                  :label="`${field.label}（${field.name}）`"
                  :value="field.name"
                />
              </el-option-group>
            </el-select>
            <el-button size="small" :disabled="!pendingColumnField" data-testid="column-add-btn" @click="addColumn">
              添加列
            </el-button>
          </div>
        </template>
      </section>

      <section v-if="isApi" class="designer-section">
        <h4 class="section-title">列配置</h4>
        <el-table :data="columns" size="small" border data-testid="api-column-table">
          <el-table-column label="顺序" width="112" align="center">
            <template #default="{ $index }">
              <div class="order-cell">
                <span class="order-index">{{ $index + 1 }}</span>
                <el-button
                  size="small"
                  link
                  :disabled="$index === 0"
                  data-testid="column-move-up"
                  @click="moveColumn($index, -1)"
                >
                  ↑
                </el-button>
                <el-button
                  size="small"
                  link
                  :disabled="$index === columns.length - 1"
                  data-testid="column-move-down"
                  @click="moveColumn($index, 1)"
                >
                  ↓
                </el-button>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="字段名" min-width="150">
            <template #default="{ row }">
              <el-input
                v-model="row.field"
                size="small"
                placeholder="响应字段键，如 id"
                data-testid="api-column-field"
              />
            </template>
          </el-table-column>
          <el-table-column label="列标题" width="150">
            <template #default="{ row }">
              <el-input v-model="row.title" size="small" placeholder="默认同字段名" data-testid="column-title" />
            </template>
          </el-table-column>
          <el-table-column label="显示" width="70" align="center">
            <template #default="{ row }">
              <el-switch v-model="row.visible" size="small" data-testid="column-visible" />
            </template>
          </el-table-column>
          <el-table-column label="宽度(px)" width="110">
            <template #default="{ row }">
              <el-input-number
                v-model="row.width"
                :min="1"
                :max="2000"
                :controls="false"
                :value-on-clear="null"
                size="small"
                placeholder="自动"
                data-testid="column-width"
              />
            </template>
          </el-table-column>
          <el-table-column label="格式化" min-width="200">
            <template #default="{ row }">
              <div class="format-cell">
                <el-select
                  v-model="row.format"
                  size="small"
                  class="format-select"
                  data-testid="column-format"
                  @change="handleFormatChange(row)"
                >
                  <el-option
                    v-for="format in API_COLUMN_FORMATS"
                    :key="format"
                    :label="FORMAT_LABELS[format]"
                    :value="format"
                  />
                </el-select>
                <el-input
                  v-if="row.format === 'date'"
                  v-model="row.dateFormat"
                  size="small"
                  class="date-format-input"
                  placeholder="YYYY-MM-DD"
                  maxlength="32"
                  data-testid="column-date-format"
                />
              </div>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="70" align="center">
            <template #default="{ $index }">
              <el-button size="small" link type="danger" data-testid="column-remove-btn" @click="removeColumn($index)">
                移除
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <div class="add-row">
          <el-input
            v-model="apiColumnField"
            size="small"
            placeholder="输入响应字段键，如 id / name"
            class="add-field-select"
            data-testid="api-column-add-field"
            @keyup.enter="addApiColumn"
          />
          <el-button
            size="small"
            :disabled="!apiColumnField.trim()"
            data-testid="api-column-add-btn"
            @click="addApiColumn"
          >
            添加列
          </el-button>
        </div>
      </section>

      <section v-if="!isApi" class="designer-section">
        <h4 class="section-title">搜索项</h4>
        <p v-if="!currentForm" class="section-hint">请先选择数据源表单，选择后可配置顶部搜索项。</p>
        <template v-else>
          <el-table :data="searchItems" size="small" border data-testid="designer-search-table">
            <el-table-column label="字段" min-width="160">
              <template #default="{ row }">
                <el-select
                  v-model="row.field"
                  size="small"
                  filterable
                  data-testid="search-item-field"
                  @change="handleSearchFieldChange(row)"
                >
                  <el-option-group v-for="group in fieldGroups" :key="group.key" :label="group.label">
                    <el-option
                      v-for="field in group.fields"
                      :key="field.name"
                      :label="`${field.label}（${field.name}）`"
                      :value="field.name"
                    />
                  </el-option-group>
                </el-select>
              </template>
            </el-table-column>
            <el-table-column label="运算符" width="150">
              <template #default="{ row }">
                <el-select v-model="row.operator" size="small" data-testid="search-item-operator">
                  <el-option
                    v-for="operator in operatorOptionsForField(row.field)"
                    :key="operator"
                    :label="OPERATOR_LABELS[operator]"
                    :value="operator"
                  />
                </el-select>
              </template>
            </el-table-column>
            <el-table-column label="控件" width="160">
              <template #default="{ row }">
                <el-select
                  v-model="row.control"
                  size="small"
                  :disabled="isValuelessOperator(row.operator)"
                  data-testid="search-item-control"
                >
                  <el-option
                    v-for="control in VIEW_CONTROL_TYPES"
                    :key="control"
                    :label="CONTROL_LABELS[control as ViewControlType]"
                    :value="control"
                  />
                </el-select>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="70" align="center">
              <template #default="{ $index }">
                <el-button
                  size="small"
                  link
                  type="danger"
                  data-testid="search-item-remove-btn"
                  @click="removeSearchItem($index)"
                >
                  移除
                </el-button>
              </template>
            </el-table-column>
          </el-table>
          <div class="add-row">
            <el-button size="small" data-testid="search-item-add-btn" @click="addSearchItem">添加搜索项</el-button>
          </div>
        </template>
      </section>

      <section v-if="isApi" class="designer-section">
        <h4 class="section-title">搜索项</h4>
        <p class="section-hint">
          搜索项字段键对上运行时筛选条件，并映射为转发给自定义 API 的查询参数名（缺省同字段键）。
        </p>
        <el-table :data="searchItems" size="small" border data-testid="designer-search-table">
          <el-table-column label="字段键" min-width="120">
            <template #default="{ row }">
              <el-input v-model="row.field" size="small" placeholder="如 keyword" data-testid="api-search-field" />
            </template>
          </el-table-column>
          <el-table-column label="显示名称" width="130">
            <template #default="{ row }">
              <el-input v-model="row.label" size="small" placeholder="缺省同字段键" data-testid="api-search-label" />
            </template>
          </el-table-column>
          <el-table-column label="查询参数名" width="130">
            <template #default="{ row }">
              <el-input v-model="row.param" size="small" placeholder="缺省同字段键" data-testid="api-search-param" />
            </template>
          </el-table-column>
          <el-table-column label="运算符" width="140">
            <template #default="{ row }">
              <el-select v-model="row.operator" size="small" data-testid="search-item-operator">
                <el-option
                  v-for="operator in VIEW_FILTER_OPERATORS"
                  :key="operator"
                  :label="OPERATOR_LABELS[operator]"
                  :value="operator"
                />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column label="控件" width="150">
            <template #default="{ row }">
              <el-select
                v-model="row.control"
                size="small"
                :disabled="isValuelessOperator(row.operator)"
                data-testid="search-item-control"
              >
                <el-option
                  v-for="control in API_SEARCH_CONTROLS"
                  :key="control"
                  :label="CONTROL_LABELS[control]"
                  :value="control"
                />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="70" align="center">
            <template #default="{ $index }">
              <el-button
                size="small"
                link
                type="danger"
                data-testid="search-item-remove-btn"
                @click="removeSearchItem($index)"
              >
                移除
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <div class="add-row">
          <el-button size="small" data-testid="search-item-add-btn" @click="addSearchItem">添加搜索项</el-button>
        </div>
      </section>

      <section class="designer-section" data-testid="designer-button-config">
        <h4 class="section-title">按钮配置</h4>
        <p class="section-hint">
          视图标准按钮固定为 新增、编辑、删除、查看、导入、导入模板、导出、批量删除 8 个（工具栏 /
          行操作）；新建默认带入前 4 个，可本地修改显示名称、图标、位置、显隐与排序。批量删除与删除共用删除权限
          <code>menu:&lt;menuId&gt;:delete</code>；导入仅数据源为单表单的视图可用；「导入模板」按钮可配置模板地址（站内
          <code>/files/&lt;uuid&gt;</code> 或外部 http(s)
          URL）。也可添加视图内联自定义按钮（名称、图标、位置与点击事件脚本
          <code>function onClick($inject){...}</code>），随视图保存，权限码
          <code>menu:&lt;menuId&gt;:custom:&lt;按钮键&gt;</code>；脚本在用户浏览器执行，保存仅做语法校验。
        </p>
        <p v-if="buttons.length === 0" class="section-hint" data-testid="view-button-empty-hint">未配置按钮</p>
        <el-table v-else :data="buttons" size="small" border class="button-table" data-testid="designer-button-table">
          <el-table-column label="顺序" width="104" align="center">
            <template #default="{ $index }">
              <div class="order-cell">
                <el-button
                  size="small"
                  link
                  :disabled="$index === 0"
                  data-testid="view-button-move-up"
                  @click="moveButtonConfig($index, -1)"
                >
                  ↑
                </el-button>
                <el-button
                  size="small"
                  link
                  :disabled="$index === buttons.length - 1"
                  data-testid="view-button-move-down"
                  @click="moveButtonConfig($index, 1)"
                >
                  ↓
                </el-button>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="按钮" min-width="150">
            <template #default="{ row }">
              <div class="field-cell">
                <span>{{ buttonConfigLabelOf(row) }}</span>
                <el-tag size="small" type="info" class="field-type-tag">
                  {{ buttonConfigCodeOf(row) }}
                </el-tag>
                <el-tag v-if="isInlineCustomButton(row)" size="small" type="warning" class="field-type-tag">
                  自定义
                </el-tag>
                <el-tag v-else-if="isLegacyCustomButton(row)" size="small" type="info" class="field-type-tag">
                  旧自定义（兼容）
                </el-tag>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="显示名称" width="150">
            <template #default="{ row }">
              <el-input
                v-model="row.label"
                size="small"
                :placeholder="buttonConfigNameOf(row)"
                maxlength="64"
                data-testid="view-button-label"
              />
            </template>
          </el-table-column>
          <el-table-column label="图标" width="120">
            <template #default="{ row }">
              <el-input
                v-model="row.icon"
                size="small"
                :placeholder="buttonConfigIconOf(row)"
                maxlength="64"
                data-testid="view-button-icon"
              />
            </template>
          </el-table-column>
          <el-table-column label="位置" width="120">
            <template #default="{ row }">
              <el-select v-model="row.position" size="small" data-testid="view-button-position">
                <el-option
                  v-for="position in VIEW_BUTTON_POSITIONS"
                  :key="position"
                  :label="VIEW_BUTTON_POSITION_LABELS[position as ViewButtonPosition]"
                  :value="position"
                />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column label="模板地址" min-width="220">
            <template #default="{ row }">
              <el-input
                v-if="row.action === 'importTemplate'"
                v-model="row.templateUrl"
                size="small"
                placeholder="/files/<uuid> 或 https://..."
                maxlength="512"
                data-testid="view-button-template-url"
              />
              <span v-else class="template-url-empty">—</span>
            </template>
          </el-table-column>
          <el-table-column label="事件" width="100" align="center">
            <template #default="{ row, $index }">
              <el-button
                v-if="isInlineCustomButton(row)"
                size="small"
                link
                type="primary"
                data-testid="view-button-events-btn"
                @click="openEventConfig($index)"
              >
                事件配置
              </el-button>
              <span v-else class="template-url-empty">—</span>
            </template>
          </el-table-column>
          <el-table-column label="显示" width="70" align="center">
            <template #default="{ row }">
              <el-switch v-model="row.visible" size="small" data-testid="view-button-visible" />
            </template>
          </el-table-column>
          <el-table-column label="操作" width="70" align="center">
            <template #default="{ $index }">
              <el-button
                size="small"
                link
                type="danger"
                data-testid="view-button-remove-btn"
                @click="removeButtonConfig($index)"
              >
                移除
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <div class="add-row">
          <el-select
            v-model="buttonToAdd"
            size="small"
            placeholder="选择要添加的标准按钮"
            filterable
            class="add-field-select"
            data-testid="view-button-add-select"
          >
            <el-option
              v-for="item in availableButtons"
              :key="item.action"
              :label="`${item.name}（action:${item.action}）`"
              :value="item.action"
            />
          </el-select>
          <el-button
            size="small"
            :disabled="buttonToAdd === null"
            data-testid="view-button-add-btn"
            @click="addButtonConfig(buttonToAdd)"
          >
            添加按钮
          </el-button>
          <el-button size="small" data-testid="view-custom-button-add-btn" @click="addCustomButtonConfig">
            添加自定义按钮
          </el-button>
        </div>
      </section>
    </template>
    <EventConfigDialog
      v-model="eventDialogVisible"
      :title="`按钮「${eventDialogButtonLabel}」事件配置`"
      :events="buttonEventDefinitions"
      :value="eventDialogValue"
      @save="handleEventConfigSave"
    />
  </div>
</template>

<style scoped>
.view-designer {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 24px;
  overflow: auto;
  user-select: text;
}

.designer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.designer-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--lc-text);
}

.designer-actions {
  display: flex;
  gap: 8px;
}

.designer-loading,
.designer-load-error {
  font-size: 13px;
  color: var(--lc-text-muted);
}

.designer-alert {
  margin-bottom: 4px;
}

.designer-section {
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  padding: 10px 12px 12px;
  background: var(--lc-surface);
}

.section-title {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.section-hint {
  margin: 0;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.section-sub-title {
  font-size: 12px;
  color: var(--lc-text-3);
}

.api-headers {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
}

.api-headers-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.api-header-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.basic-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  column-gap: 12px;
}

.order-cell {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.order-index {
  min-width: 16px;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.field-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}

.field-type-tag {
  font-size: 11px;
}

.format-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.format-select {
  width: 100%;
}

.date-format-input {
  width: 100%;
}

.add-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.add-field-select {
  width: 240px;
}

.join-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.join-alias-input {
  width: 110px;
}

.join-form-select {
  width: 130px;
}

.join-field-select {
  width: 170px;
}

.join-eq {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.button-table {
  margin-top: 6px;
}

.template-url-empty {
  color: var(--lc-text-muted);
}
</style>

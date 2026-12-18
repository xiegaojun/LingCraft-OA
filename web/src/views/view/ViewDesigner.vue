<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { ApiError } from '@/api/http';
import { createView, fetchViewOptions, updateView } from '@/api/views';
import type {
  FormField,
  ViewApiConfig,
  ViewColumn,
  ViewColumnFormat,
  ViewControlType,
  ViewFilterOperator,
  ViewFormOption,
  ViewItem,
  ViewPayload,
  ViewSearchItem,
  ViewSourceType,
} from '@/types/api';
import { FIELD_TYPE_LABELS } from '../form/form-schema';
import {
  API_COLUMN_FORMATS,
  API_SEARCH_CONTROLS,
  CONTROL_LABELS,
  DEFAULT_API_TIMEOUT_MS,
  FORMAT_LABELS,
  OPERATOR_LABELS,
  VIEW_API_METHODS,
  VIEW_COLUMN_FORMATS,
  VIEW_CONTROL_TYPES,
  VIEW_FILTER_OPERATORS,
  VIEW_PAGE_SIZE_OPTIONS,
  VIEW_SOURCE_LABELS,
  VIEW_SOURCE_TYPES,
  defaultControlForField,
  isValuelessOperator,
  operatorsForFieldType,
} from './view-rules';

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
const viewName = ref('');
const sourceType = ref<ViewSourceType>('single');
const formId = ref<number | null>(null);
const apiConfig = ref<ViewApiConfig>(emptyApiConfig());
const pageSize = ref<number>(20);
const columns = ref<ViewColumn[]>([]);
const searchItems = ref<ViewSearchItem[]>([]);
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

/** 组合视图可用的被关联表单字段（合成名 relation.target，标签「主字段 / 目标字段」） */
const joinFields = computed<FormField[]>(() => {
  if (sourceType.value !== 'join') {
    return [];
  }
  const mainForm = currentForm.value;
  if (!mainForm) {
    return [];
  }
  const result: FormField[] = [];
  for (const field of mainForm.fields) {
    if (field.type !== 'relation' || field.hidden || !field.targetFormId) {
      continue;
    }
    const targetForm = formOptions.value.find((item) => item.id === field.targetFormId);
    if (!targetForm) {
      continue;
    }
    for (const targetField of targetForm.fields) {
      if (targetField.hidden) {
        continue;
      }
      result.push({
        ...targetField,
        name: `${field.name}.${targetField.name}`,
        label: `${field.label} / ${targetField.label}`,
      });
    }
  }
  return result;
});

/** 当前数据源可配置的全部字段：主表单字段 + 组合视图的被关联表单字段 */
const addressableFields = computed<FormField[]>(() => [...(currentForm.value?.fields ?? []), ...joinFields.value]);

const fieldMap = computed<Record<string, FormField>>(() => {
  const map: Record<string, FormField> = {};
  for (const field of addressableFields.value) {
    map[field.name] = field;
  }
  return map;
});

/** 可添加到列配置的字段：当前数据源中尚未作为列存在的字段 */
const addableFields = computed(() =>
  addressableFields.value.filter((field) => !columns.value.some((column) => column.field === field.name)),
);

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
    formOptions.value = await fetchViewOptions();
    if (props.view) {
      viewName.value = props.view.name;
      sourceType.value = props.view.sourceType ?? 'single';
      formId.value = props.view.formId;
      pageSize.value = props.view.pageSize;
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
      pageSize.value = 20;
      columns.value = [];
      searchItems.value = [];
    }
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '视图配置加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

/** 切换数据源类型：重置列与搜索项（组合视图沿用已选主表单，自定义 API 清空表单） */
function handleSourceTypeChange(): void {
  errorMessage.value = '';
  pendingColumnField.value = '';
  apiColumnField.value = '';
  if (sourceType.value === 'api') {
    formId.value = null;
    columns.value = [];
    searchItems.value = [];
    return;
  }
  columns.value = defaultColumnsFor(currentForm.value?.fields ?? []);
  searchItems.value = [];
}

/** 切换数据源表单：按新表单字段重置列与搜索项 */
function handleFormChange(): void {
  columns.value = defaultColumnsFor(currentForm.value?.fields ?? []);
  searchItems.value = [];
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

/** 搜索项字段变化：运算符不在新字段类型白名单时回退为第一个可用运算符，控件回退为默认控件 */
function handleSearchFieldChange(item: ViewSearchItem): void {
  const field = fieldOf(item.field);
  const allowed = operatorsForFieldType(field?.type);
  if (!allowed.includes(item.operator)) {
    item.operator = allowed[0];
  }
  if (!VIEW_CONTROL_TYPES.includes(item.control)) {
    item.control = defaultControlForField(field);
  }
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
  if (isApi.value) {
    return {
      name,
      sourceType: 'api',
      apiConfig: buildApiConfigPayload(),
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
      pageSize: pageSize.value,
    };
  }
  return {
    name,
    sourceType: sourceType.value,
    formId: formId.value as number,
    columns: buildColumnsPayload(),
    searchItems: searchItems.value.map((item) => ({
      field: item.field.trim(),
      operator: item.operator,
      control: item.control,
    })),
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
        </el-form>
        <p v-if="sourceType === 'join'" class="section-hint" data-testid="join-hint">
          组合多个表单：以主表单为数据主体，主表单的关联表单字段会自动 LEFT JOIN
          被关联表单；被关联表单字段只读，可在下方列配置与搜索项中添加。
        </p>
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
              class="add-field-select"
              data-testid="column-add-field"
            >
              <el-option
                v-for="field in addableFields"
                :key="field.name"
                :label="`${field.label}（${field.name}）`"
                :value="field.name"
              />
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
                  data-testid="search-item-field"
                  @change="handleSearchFieldChange(row)"
                >
                  <el-option
                    v-for="field in addressableFields"
                    :key="field.name"
                    :label="field.label"
                    :value="field.name"
                  />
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
    </template>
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
</style>

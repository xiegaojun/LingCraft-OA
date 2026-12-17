<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { ApiError } from '@/api/http';
import { createView, fetchViewOptions, updateView } from '@/api/views';
import type {
  FormField,
  ViewColumn,
  ViewColumnFormat,
  ViewControlType,
  ViewFilterOperator,
  ViewFormOption,
  ViewItem,
  ViewPayload,
  ViewSearchItem,
} from '@/types/api';
import {
  CONTROL_LABELS,
  FORMAT_LABELS,
  OPERATOR_LABELS,
  VIEW_COLUMN_FORMATS,
  VIEW_CONTROL_TYPES,
  VIEW_PAGE_SIZE_OPTIONS,
  defaultControlForField,
  operatorsForFieldType,
} from './view-rules';

/**
 * 视图设计器：配置数据源（单个表单）、列（字段/列标题/显示/顺序/宽度/格式化）与
 * 顶部搜索项（字段/运算符/控件）、分页大小（10/20/50/100，默认 20）。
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
const formId = ref<number | null>(null);
const pageSize = ref<number>(20);
const columns = ref<ViewColumn[]>([]);
const searchItems = ref<ViewSearchItem[]>([]);
const pendingColumnField = ref('');

const FIELD_TYPE_LABELS: Record<string, string> = {
  input: '单行文本',
  textarea: '多行文本',
  number: '数字',
  date: '日期',
  datetime: '日期时间',
  radio: '单选',
  checkbox: '多选',
  select: '下拉单选',
  multiSelect: '下拉多选',
  switch: '开关',
  userSelect: '用户选择',
  deptSelect: '部门选择',
  relation: '关联表单',
  serial: '流水号',
};

const isEditing = computed(() => Boolean(props.view));

const currentForm = computed<ViewFormOption | null>(
  () => formOptions.value.find((form) => form.id === formId.value) ?? null,
);

const fieldMap = computed<Record<string, FormField>>(() => {
  const map: Record<string, FormField> = {};
  for (const field of currentForm.value?.fields ?? []) {
    map[field.name] = field;
  }
  return map;
});

/** 可添加到列配置的字段：当前表单中尚未作为列存在的字段 */
const addableFields = computed(() =>
  (currentForm.value?.fields ?? []).filter((field) => !columns.value.some((column) => column.field === field.name)),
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
      formId.value = props.view.formId;
      pageSize.value = props.view.pageSize;
      columns.value = [...props.view.columns]
        .sort((a, b) => a.order - b.order)
        .map((column) => ({ ...column }));
      searchItems.value = props.view.searchItems.map((item) => ({ ...item }));
      normalizeOrders();
    } else {
      viewName.value = '';
      formId.value = null;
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
  const fields = currentForm.value?.fields ?? [];
  if (fields.length === 0) {
    errorMessage.value = '请先选择数据源表单';
    return;
  }
  const used = new Set(searchItems.value.map((item) => `${item.field}:${item.operator}`));
  const field = fields.find((candidate) =>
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

function buildPayload(): ViewPayload {
  return {
    name: viewName.value.trim(),
    formId: formId.value as number,
    columns: columns.value.map((column, index) => ({
      field: column.field,
      title: column.title.trim(),
      visible: column.visible,
      order: index,
      width: typeof column.width === 'number' && Number.isFinite(column.width) ? column.width : null,
      format: column.format,
      dateFormat: column.format === 'date' ? column.dateFormat?.trim() || null : null,
    })),
    searchItems: searchItems.value.map((item) => ({
      field: item.field,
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
  if (formId.value === null) {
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
        <el-form label-width="88px" size="small" class="basic-form" @submit.prevent>
          <el-form-item label="视图名称" required>
            <el-input
              v-model="viewName"
              placeholder="请输入视图名称"
              maxlength="64"
              data-testid="view-designer-name"
            />
          </el-form-item>
          <el-form-item label="数据源" required>
            <el-select
              v-model="formId"
              placeholder="请选择数据源表单"
              filterable
              data-testid="view-designer-form"
              @change="handleFormChange"
            >
              <el-option v-for="formItem in formOptions" :key="formItem.id" :label="formItem.name" :value="formItem.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="分页大小">
            <el-select v-model="pageSize" data-testid="view-designer-page-size">
              <el-option v-for="size in VIEW_PAGE_SIZE_OPTIONS" :key="size" :label="`${size} 条/页`" :value="size" />
            </el-select>
          </el-form-item>
        </el-form>
      </section>

      <section class="designer-section">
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
                <el-button size="small" link type="danger" data-testid="column-remove-btn" @click="removeColumn($index)">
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
            <el-button
              size="small"
              :disabled="!pendingColumnField"
              data-testid="column-add-btn"
              @click="addColumn"
            >
              添加列
            </el-button>
          </div>
        </template>
      </section>

      <section class="designer-section">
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
                    v-for="field in currentForm.fields"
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
                <el-select v-model="row.control" size="small" data-testid="search-item-control">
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
                <el-button size="small" link type="danger" data-testid="search-item-remove-btn" @click="removeSearchItem($index)">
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
  color: #0f172a;
}

.designer-actions {
  display: flex;
  gap: 8px;
}

.designer-loading,
.designer-load-error {
  font-size: 13px;
  color: #475569;
}

.designer-alert {
  margin-bottom: 4px;
}

.designer-section {
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 10px;
  padding: 10px 12px 12px;
  background: rgba(255, 255, 255, 0.72);
}

.section-title {
  margin: 0 0 8px;
  font-size: 13px;
  color: #334155;
}

.section-hint {
  margin: 0;
  font-size: 12px;
  color: #64748b;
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
  color: #475569;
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

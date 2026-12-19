<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { deleteRecord, fetchForm } from '@/api/forms';
import { ApiError } from '@/api/http';
import { fetchView, fetchViewData, fetchViewRuntimeButtons } from '@/api/views';
import MenuIcon from '@/components/MenuIcon.vue';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore, type TabSavedDetail } from '@/stores/desktop';
import type {
  FormField,
  FormItem,
  FormRecordItem,
  MenuItem,
  ViewColumn,
  ViewFilter,
  ViewItem,
  ViewRuntimeButtonItem,
  ViewSearchItem,
} from '@/types/api';
import { executeUserScript } from '@/utils/script-runner';
import { formatViewCell } from './view-format';
import { OPERATOR_LABELS, isListOperator, isValuelessOperator } from './view-rules';
import { buildViewScriptApi, buildViewScriptCtx } from './view-script-api';

/**
 * 视图运行时窗口（视图类菜单）：顶部搜索表单（按视图 searchItems 配置渲染）+ 表格（按列配置格式化）
 * + 分页 + 行操作（新增/编辑/删除）。
 * - 行操作按钮按按钮权限显示：menu:<当前菜单id>:add|edit|delete（auth.hasButton）；
 * - 新增/编辑在当前窗口打开主表单运行时子标签（编辑带记录 id，按标签携带视图菜单 id 作为 X-Menu-Id 权限上下文）；
 * - 子标签保存成功后自动关闭并触发本窗口标签上下文内的保存事件，列表据此刷新；
 * - 删除为软删，请求头携带 X-Menu-Id 由后端校验 menu:<menuId>:delete 按钮权限。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const auth = useAuthStore();
const desktop = useDesktopStore();

const loading = ref(true);
const loadError = ref('');
const dataError = ref('');
const dataLoading = ref(false);
const view = ref<ViewItem | null>(null);
const form = ref<FormItem | null>(null);
const records = ref<FormRecordItem[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const searchValues = reactive<Record<string, any>>({});
const appliedFilters = ref<ViewFilter[]>([]);
/** 视图自定义按钮（绑定到视图或其视图菜单的可见自定义按钮，后端已按当前用户按钮权限过滤） */
const runtimeButtons = ref<ViewRuntimeButtonItem[]>([]);
/** 表格当前勾选行（视图 api.getSelectedRows 数据源） */
const selectedRows = ref<FormRecordItem[]>([]);

const viewId = computed(() => {
  const parsed = Number(props.menu.target);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
});

const fieldMap = computed<Record<string, FormField>>(() => {
  const map: Record<string, FormField> = {};
  for (const field of form.value?.fields ?? []) {
    map[field.name] = field;
  }
  for (const field of view.value?.joinedFields ?? []) {
    map[field.name] = field;
  }
  return map;
});

const isApi = computed(() => view.value?.sourceType === 'api');

const searchItems = computed<ViewSearchItem[]>(() => view.value?.searchItems ?? []);

const visibleColumns = computed<ViewColumn[]>(() => {
  if (!view.value) {
    return [];
  }
  return view.value.columns.filter((column) => column.visible).sort((a, b) => a.order - b.order);
});

// 自定义 API 数据源无表单主体：不提供新增/编辑/删除等表单行操作
const canAdd = computed(() => !isApi.value && Boolean(form.value) && auth.hasButton(`menu:${props.menu.id}:add`));
const canEdit = computed(() => !isApi.value && Boolean(form.value) && auth.hasButton(`menu:${props.menu.id}:edit`));
const canDelete = computed(() => !isApi.value && Boolean(form.value) && auth.hasButton(`menu:${props.menu.id}:delete`));
const hasRowActions = computed(() => canEdit.value || canDelete.value);

function fieldOf(name: string): FormField | undefined {
  return fieldMap.value[name];
}

function fieldLabel(name: string): string {
  return fieldOf(name)?.label ?? name;
}

function columnTitle(column: ViewColumn): string {
  return column.title || fieldLabel(column.field);
}

function searchItemLabel(item: ViewSearchItem): string {
  const base = isApi.value ? item.label || item.field : fieldLabel(item.field);
  if (item.operator === 'eq') {
    return base;
  }
  return `${base}（${OPERATOR_LABELS[item.operator]}）`;
}

function formatCell(column: ViewColumn, record: FormRecordItem): string {
  return formatViewCell(column, fieldOf(column.field), record);
}

/** 行 key：表单记录用 id；自定义 API 行可能没有 id，退化为当前页内下标 */
function rowKeyOf(row: FormRecordItem): string | number {
  const id = row.id;
  if (typeof id === 'number' || typeof id === 'string') {
    return id;
  }
  return records.value.indexOf(row);
}

function resetSearchValues(): void {
  for (const key of Object.keys(searchValues)) {
    delete searchValues[key];
  }
  for (const [index, item] of searchItems.value.entries()) {
    if (isValuelessOperator(item.operator)) {
      searchValues[index] = undefined;
    } else if (isListOperator(item.operator)) {
      searchValues[index] = [];
    } else if (item.operator === 'between' && item.control !== 'date' && item.control !== 'datetime') {
      searchValues[index] = ['', ''];
    } else {
      searchValues[index] = undefined;
    }
  }
}

/** 搜索项是否带固定可选项（选项类/多选字段）；否则 in/notIn 多选控件允许输入后回车添加 */
function hasSearchOptions(item: ViewSearchItem): boolean {
  return (fieldOf(item.field)?.options.length ?? 0) > 0;
}

function coerceValue(item: ViewSearchItem, raw: unknown): unknown {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw === 'boolean') {
    return raw;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : undefined;
  }
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text === '') {
      return undefined;
    }
    const field = fieldOf(item.field);
    if (item.control === 'number' || field?.type === 'number') {
      const num = Number(text);
      return Number.isFinite(num) ? num : undefined;
    }
    return text;
  }
  return raw;
}

function buildFilters(): ViewFilter[] {
  const filters: ViewFilter[] = [];
  searchItems.value.forEach((item, index) => {
    const raw = searchValues[index];
    if (isValuelessOperator(item.operator)) {
      filters.push({ field: item.field, operator: item.operator, value: null });
      return;
    }
    if (isListOperator(item.operator)) {
      if (!Array.isArray(raw)) {
        return;
      }
      const values = raw.map((entry) => coerceValue(item, entry)).filter((entry) => entry !== undefined);
      if (values.length === 0) {
        return;
      }
      filters.push({ field: item.field, operator: item.operator, value: values });
      return;
    }
    if (item.operator === 'between') {
      if (!Array.isArray(raw)) {
        return;
      }
      const start = coerceValue(item, raw[0]);
      const end = coerceValue(item, raw[1]);
      if (start === undefined || end === undefined) {
        return;
      }
      filters.push({ field: item.field, operator: 'between', value: [start, end] });
      return;
    }
    const value = coerceValue(item, raw);
    if (value === undefined) {
      return;
    }
    filters.push({ field: item.field, operator: item.operator, value });
  });
  return filters;
}

async function loadData(): Promise<void> {
  if (!view.value) {
    return;
  }
  dataLoading.value = true;
  dataError.value = '';
  try {
    const result = await fetchViewData(view.value.id, {
      page: page.value,
      pageSize: pageSize.value,
      filters: appliedFilters.value,
    });
    records.value = result.list;
    total.value = result.total;
    page.value = result.page;
    pageSize.value = result.pageSize;
    selectedRows.value = [];
  } catch (error) {
    dataError.value = error instanceof ApiError ? error.message : '数据加载失败，请稍后重试';
    records.value = [];
  } finally {
    dataLoading.value = false;
  }
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  dataError.value = '';
  try {
    if (!viewId.value) {
      throw new Error('该菜单未绑定目标视图');
    }
    const loadedView = await fetchView(viewId.value);
    const loadedForm = loadedView.formId !== null ? await fetchForm(loadedView.formId) : null;
    view.value = loadedView;
    form.value = loadedForm;
    page.value = 1;
    pageSize.value = loadedView.pageSize;
    appliedFilters.value = [];
    resetSearchValues();
    try {
      runtimeButtons.value = await fetchViewRuntimeButtons(loadedView.id, props.menu.id);
    } catch {
      runtimeButtons.value = [];
    }
    await loadData();
  } catch (error) {
    loadError.value = error instanceof ApiError || error instanceof Error ? error.message : '视图加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

function handleSearch(): void {
  appliedFilters.value = buildFilters();
  page.value = 1;
  void loadData();
}

function handleReset(): void {
  resetSearchValues();
  appliedFilters.value = [];
  page.value = 1;
  void loadData();
}

function handlePageChange(nextPage: number): void {
  page.value = nextPage;
  void loadData();
}

function handlePageSizeChange(nextSize: number): void {
  pageSize.value = nextSize;
  page.value = 1;
  void loadData();
}

function openCreate(): void {
  if (!view.value || !form.value || view.value.formId === null) {
    return;
  }
  desktop.openFormTab(props.menu.id, view.value.formId, form.value.name, {
    recordId: null,
    permissionMenuId: props.menu.id,
  });
}

function openEdit(record: FormRecordItem): void {
  if (!view.value || !form.value || view.value.formId === null) {
    return;
  }
  desktop.openFormTab(props.menu.id, view.value.formId, form.value.name, {
    recordId: record.id,
    permissionMenuId: props.menu.id,
  });
}

async function handleDelete(record: FormRecordItem): Promise<void> {
  if (!view.value || view.value.formId === null) {
    return;
  }
  try {
    await ElMessageBox.confirm(`确定删除记录 #${record.id} 吗？删除后列表将不再显示该记录。`, '删除记录', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await deleteRecord(view.value.formId, record.id, { menuId: props.menu.id });
    ElMessage.success('记录已删除');
    if (records.value.length === 1 && page.value > 1) {
      page.value -= 1;
    }
    await loadData();
  } catch (error) {
    const message = error instanceof ApiError ? error.message : '删除失败，请稍后重试';
    dataError.value = message;
    ElMessage.error(message);
  }
}

/** 表格勾选变化：同步视图 api.getSelectedRows 数据源 */
function handleSelectionChange(rows: FormRecordItem[]): void {
  selectedRows.value = rows;
}

/** 脚本内 openForm(target, params?)：在当前视图窗口打开表单运行时子标签（带视图菜单权限上下文） */
async function openFormFromScript(rawTarget: unknown, rawParams?: unknown): Promise<void> {
  const targetId = typeof rawTarget === 'number' ? rawTarget : Number(String(rawTarget ?? '').trim());
  if (!Number.isInteger(targetId) || targetId <= 0) {
    throw new Error('openForm 需要合法的目标表单 ID');
  }
  const params = rawParams && typeof rawParams === 'object' ? (rawParams as Record<string, unknown>) : {};
  const rawRecordId = params.recordId;
  const recordId =
    typeof rawRecordId === 'number' && Number.isInteger(rawRecordId) && rawRecordId > 0 ? rawRecordId : null;
  const targetForm = form.value && view.value?.formId === targetId ? form.value : await fetchForm(targetId);
  desktop.openFormTab(props.menu.id, targetId, targetForm.name, {
    recordId,
    permissionMenuId: props.menu.id,
  });
}

/** 视图自定义按钮点击：执行按钮定义保存的脚本（视图 api + 只读 ctx；错误由执行器捕获提示） */
async function handleCustomButtonClick(button: ViewRuntimeButtonItem): Promise<void> {
  if (!auth.hasButton(button.code)) {
    return;
  }
  if (!button.script || button.script.trim() === '') {
    ElMessage.info('该按钮未配置脚本');
    return;
  }
  const api = buildViewScriptApi({
    menuId: props.menu.id,
    user: auth.user,
    getSelectedRows: () => selectedRows.value.map((row) => ({ ...row })),
    refresh: () => loadData(),
    openForm: (target, params) => openFormFromScript(target, params),
  });
  const ctx = buildViewScriptCtx({ menuId: props.menu.id, user: auth.user });
  await executeUserScript(button.script, api, ctx, { label: `按钮「${button.label}」` });
}

/** 表单子标签保存成功后刷新列表（新增的记录不在当前页时回到第 1 页） */
function onTabSaved(detail: TabSavedDetail): void {  if (!view.value || detail.formId !== view.value.formId) {
    return;
  }
  if (
    detail.recordId !== null &&
    detail.recordId !== undefined &&
    !records.value.some((record) => record.id === detail.recordId)
  ) {
    page.value = 1;
  }
  void loadData();
}

let unsubscribeTabSaved: (() => void) | null = null;

onMounted(() => {
  unsubscribeTabSaved = desktop.onTabSaved(props.menu.id, onTabSaved);
  void load();
});

onUnmounted(() => {
  unsubscribeTabSaved?.();
});
</script>

<template>
  <div
    class="view-runtime"
    data-testid="view-runtime-view"
    :data-view-id="viewId ?? ''"
    :data-source-type="view?.sourceType ?? ''"
  >
    <div v-if="loading" class="runtime-loading" data-testid="view-runtime-loading">加载中…</div>
    <div v-else-if="loadError" class="runtime-load-error" data-testid="view-runtime-load-error">
      <p>{{ loadError }}</p>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>
    <template v-else-if="view && (form || isApi)">
      <header class="runtime-header">
        <strong class="runtime-view-name" data-testid="view-runtime-name">{{ view.name }}</strong>
        <el-button v-if="canAdd" type="primary" size="small" data-testid="view-add-btn" @click="openCreate">
          新增
        </el-button>
        <el-button
          v-for="button in runtimeButtons"
          :key="button.configId"
          size="small"
          class="view-custom-button"
          :data-testid="`view-custom-button-${button.code}`"
          :data-button-id="button.buttonId"
          @click="handleCustomButtonClick(button)"
        >
          <MenuIcon
            v-if="button.icon"
            :icon="button.icon"
            icon-type="element"
            class="view-custom-button-icon"
          />
          <span>{{ button.label }}</span>
        </el-button>
      </header>

      <el-form
        v-if="searchItems.length > 0"
        class="search-form"
        inline
        size="small"
        data-testid="view-runtime-search"
        @submit.prevent="handleSearch"
      >
        <el-form-item v-for="(item, index) in searchItems" :key="index" :label="searchItemLabel(item)">
          <span
            v-if="isValuelessOperator(item.operator)"
            class="search-no-value"
            :data-testid="`view-search-novalue-${item.field}`"
          >
            无需填写
          </span>
          <template v-else-if="item.operator === 'between'">
            <el-date-picker
              v-if="item.control === 'date'"
              v-model="searchValues[index]"
              type="daterange"
              value-format="YYYY-MM-DD"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              size="small"
              class="search-between-picker"
              :data-testid="`view-search-between-${item.field}`"
            />
            <el-date-picker
              v-else-if="item.control === 'datetime'"
              v-model="searchValues[index]"
              type="datetimerange"
              value-format="YYYY-MM-DD HH:mm:ss"
              range-separator="至"
              start-placeholder="开始时间"
              end-placeholder="结束时间"
              size="small"
              class="search-between-picker"
              :data-testid="`view-search-between-${item.field}`"
            />
            <span v-else class="search-between-inputs">
              <el-input
                v-model="searchValues[index][0]"
                size="small"
                placeholder="最小值"
                class="search-between-input"
                :data-testid="`view-search-between-start-${item.field}`"
              />
              <span class="search-between-sep">至</span>
              <el-input
                v-model="searchValues[index][1]"
                size="small"
                placeholder="最大值"
                class="search-between-input"
                :data-testid="`view-search-between-end-${item.field}`"
              />
            </span>
          </template>
          <el-select
            v-else-if="isListOperator(item.operator)"
            v-model="searchValues[index]"
            multiple
            clearable
            filterable
            :allow-create="!hasSearchOptions(item)"
            default-first-option
            size="small"
            :placeholder="hasSearchOptions(item) ? '请选择（可多选）' : '输入后回车添加'"
            class="search-control"
            :data-testid="`view-search-multi-${item.field}`"
          >
            <el-option
              v-for="option in fieldOf(item.field)?.options ?? []"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <el-select
            v-else-if="item.control === 'select'"
            v-model="searchValues[index]"
            size="small"
            clearable
            filterable
            placeholder="请选择"
            class="search-control"
            :data-testid="`view-search-select-${item.field}`"
          >
            <el-option
              v-for="option in fieldOf(item.field)?.options ?? []"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <el-select
            v-else-if="item.control === 'switch'"
            v-model="searchValues[index]"
            size="small"
            clearable
            placeholder="请选择"
            class="search-control"
            :data-testid="`view-search-switch-${item.field}`"
          >
            <el-option label="是" :value="true" />
            <el-option label="否" :value="false" />
          </el-select>
          <el-date-picker
            v-else-if="item.control === 'date'"
            v-model="searchValues[index]"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="选择日期"
            size="small"
            class="search-control"
            :data-testid="`view-search-date-${item.field}`"
          />
          <el-date-picker
            v-else-if="item.control === 'datetime'"
            v-model="searchValues[index]"
            type="datetime"
            value-format="YYYY-MM-DD HH:mm:ss"
            placeholder="选择日期时间"
            size="small"
            class="search-control"
            :data-testid="`view-search-datetime-${item.field}`"
          />
          <el-input-number
            v-else-if="item.control === 'number'"
            v-model="searchValues[index]"
            size="small"
            :controls="false"
            :value-on-clear="null"
            placeholder="请输入数字"
            class="search-control"
            :data-testid="`view-search-number-${item.field}`"
          />
          <el-input
            v-else
            v-model="searchValues[index]"
            size="small"
            clearable
            placeholder="请输入"
            class="search-control"
            :data-testid="`view-search-input-${item.field}`"
          />
        </el-form-item>
        <el-form-item>
          <el-button type="primary" size="small" data-testid="view-search-btn" @click="handleSearch">查询</el-button>
          <el-button size="small" data-testid="view-search-reset" @click="handleReset">重置</el-button>
        </el-form-item>
      </el-form>

      <el-alert
        v-if="dataError"
        :title="dataError"
        type="error"
        show-icon
        :closable="false"
        class="runtime-alert"
        data-testid="view-runtime-data-error"
      />

      <el-table
        v-loading="dataLoading"
        :data="records"
        :row-key="rowKeyOf"
        size="small"
        border
        :empty-text="dataLoading ? '加载中…' : '暂无数据'"
        data-testid="view-runtime-table"
        @selection-change="handleSelectionChange"
      >
        <el-table-column v-if="runtimeButtons.length > 0" type="selection" width="44" fixed="left" />
        <el-table-column
          v-for="column in visibleColumns"
          :key="column.field"
          :label="columnTitle(column)"
          :width="column.width ?? undefined"
          :min-width="column.width ? undefined : 120"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span :data-testid="`view-cell-${column.field}`">{{ formatCell(column, row) }}</span>
          </template>
        </el-table-column>
        <el-table-column v-if="hasRowActions" label="操作" width="130" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button
                v-if="canEdit"
                size="small"
                link
                type="primary"
                data-testid="view-row-edit-btn"
                @click="openEdit(row)"
              >
                编辑
              </el-button>
              <el-button
                v-if="canDelete"
                size="small"
                link
                type="danger"
                data-testid="view-row-delete-btn"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <div class="runtime-pagination">
        <el-pagination
          :current-page="page"
          :page-size="pageSize"
          :total="total"
          :page-sizes="[10, 20, 50, 100]"
          layout="total, sizes, prev, pager, next"
          size="small"
          background
          data-testid="view-pagination"
          @current-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
.view-runtime {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: 100%;
  padding: 14px 16px 18px;
  box-sizing: border-box;
  overflow: auto;
  user-select: text;
}

.runtime-loading,
.runtime-load-error {
  padding: 24px 8px;
  font-size: 13px;
  color: var(--lc-text-muted);
}

.runtime-load-error p {
  margin: 0 0 10px;
  color: var(--lc-danger);
}

.runtime-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
}

.runtime-view-name {
  margin-right: auto;
  font-size: 15px;
  color: var(--lc-text);
}

.view-custom-button-icon {
  margin-right: 4px;
}

.search-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 4px;
  padding: 8px 10px 2px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.search-control {
  width: 170px;
}

.search-between-picker {
  width: 240px;
}

.search-between-inputs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.search-between-input {
  width: 84px;
}

.search-between-sep {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.runtime-alert {
  margin-bottom: 2px;
}

.runtime-pagination {
  display: flex;
  justify-content: flex-end;
  padding-top: 2px;
}
</style>

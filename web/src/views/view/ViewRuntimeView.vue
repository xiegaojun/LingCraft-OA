<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { deleteRecord, fetchForm, fetchFormDeptOptions, fetchFormRecordOptions } from '@/api/forms';
import { ApiError } from '@/api/http';
import { exportView, fetchView, fetchViewData, fetchViewRuntimeButtons, importView } from '@/api/views';
import { useTablePrefs } from '@/composables/useTablePrefs';
import { useColumnSort } from '@/composables/useColumnSort';
import MenuIcon from '@/components/MenuIcon.vue';
import UserPickerTrigger from '@/components/pickers/UserPickerTrigger.vue';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore, type TabSavedDetail } from '@/stores/desktop';
import type {
  DeptTreeNode,
  FormField,
  FormItem,
  FormRecordItem,
  FormRelationRecordOption,
  MenuItem,
  ViewColumn,
  ViewFilter,
  ViewImportResult,
  ViewItem,
  ViewRuntimeButtonItem,
  ViewSearchItem,
  ViewSelectionMode,
} from '@/types/api';
import { executeEventScript } from '@/utils/event-script';
import { executeUserScript } from '@/utils/script-runner';
import { resolveActionMenuId } from '@/views/form/action-menu-context';
import { estimateRowActionsWidth, formatViewCell } from './view-format';
import {
  DEFAULT_VIEW_PAGE_SIZE,
  OPERATOR_LABELS,
  VIEW_SYSTEM_FIELDS,
  businessDisplayKeyOf,
  isListOperator,
  isSortableViewFieldType,
  isValuelessOperator,
} from './view-rules';
import { buildViewScriptApi, buildViewScriptCtx } from './view-script-api';

/**
 * 视图运行时窗口（视图类菜单）：顶部搜索表单（按视图 searchItems 配置与控件渲染）+ 表格（按列配置格式化）
 * + 勾选模式（无/单选/多选：选择列、已选数量与清除勾选）+ 分页 + 按钮配置（工具栏/行操作）。
 * - 运行时按钮来自后端统一按钮列表（视图按钮配置 + 兼容菜单按钮配置），已按当前用户生效权限码过滤；
 * - 标准按钮内置语义：新增（打开新增表单子标签）、编辑、删除、查看（只读打开表单子标签）、批量删除（作用于所选记录）；
 * - 自定义按钮执行按钮脚本（视图 api：getSelectedRows/refresh/openForm/callApi/message/confirm）；
 * - 新增/编辑/查看在当前窗口打开主表单运行时子标签（按标签携带视图菜单 id 作为 X-Menu-Id 权限上下文）；
 * - 子标签保存成功后自动关闭并触发本窗口标签上下文内的保存事件，列表据此刷新。
 */
const props = defineProps<{
  menu: MenuItem;
  /** 窗口参数指定的记录 id（脚本 api.openView(viewId, { recordId })）：加载后直接打开该记录的编辑子标签 */
  recordId?: number | null;
  /** 窗口参数 readOnly（配合 recordId）：只读查看该记录 */
  readOnly?: boolean;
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
const pageSize = ref(DEFAULT_VIEW_PAGE_SIZE);
/**
 * 列排序状态（ADR-0026）：默认 createdAt 倒序，点击列头 asc → desc → 取消回默认；不持久化。
 * 排序变化重置到第 1 页并重新加载；single/join 走服务端白名单排序，api 原样透传 sortField/sortOrder。
 */
const {
  sortField,
  sortOrder,
  defaultSort,
  sortOrdersFor,
  resetSort,
  handleSortChange: applySortChange,
  restoreDefaultSortIndicator,
} = useColumnSort({
  onChange: () => {
    page.value = 1;
    void loadData();
  },
});
const searchValues = reactive<Record<string, any>>({});
/** 无值运算符（为空/不为空）搜索项的显式启用状态：默认关闭且不随视图定义持久化（ADR-0032） */
const valuelessEnabled = reactive<Record<number, boolean>>({});
const appliedFilters = ref<ViewFilter[]>([]);
/** 运行时按钮（视图按钮配置 + 菜单按钮配置，后端已按当前用户生效权限码过滤） */
const runtimeButtons = ref<ViewRuntimeButtonItem[]>([]);
/** 表格当前勾选行（视图 api.getSelectedRows 数据源、批量操作作用对象） */
const selectedRows = ref<FormRecordItem[]>([]);
/** 单选模式当前选中的行 key */
const singleSelectedKey = ref<string | number | null>(null);
const tableRef = ref<{
  clearSelection?: () => void;
  store?: { commit?: (name: string, options: Record<string, unknown>) => void } | null;
} | null>(null);
/** 搜索项控件候选项：部门树 / 关联表单记录（用户走远程分页选择，按需加载） */
const deptTree = ref<DeptTreeNode[]>([]);
const relationSearchOptions = reactive<Record<string, FormRelationRecordOption[]>>({});
/** 脚本窗口参数 recordId 只自动打开一次记录子标签（避免重复加载时反复弹标签） */
let autoOpenedRecord = false;
/** 导入弹窗状态 */
const exportLoading = ref(false);
const importDialogVisible = ref(false);
const importFile = ref<File | null>(null);
const importFileInput = ref<HTMLInputElement | null>(null);
const importing = ref(false);
const importError = ref('');
const importResult = ref<ViewImportResult | null>(null);

const viewId = computed(() => {
  const parsed = Number(props.menu.target);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
});

/** 表格本地偏好：按「用户 + 视图身份（view:<viewId>）」持久化列宽与 pageSize，本地列宽覆盖设计器配置 */
const tablePrefs = useTablePrefs(() => (viewId.value !== null ? `view:${viewId.value}` : null));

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
const isSingleSource = computed(() => view.value?.sourceType === 'single');
/** 派生展示列（关联表单显示名/选择器姓名等）：不可排序、不显示排序箭头 */
const derivedFieldNames = computed<Set<string>>(() => {
  const names = new Set<string>();
  for (const field of form.value?.fields ?? []) {
    if (field.hidden || field.type === 'subform') {
      continue;
    }
    const key = businessDisplayKeyOf(field);
    if (key) {
      names.add(key);
    }
  }
  for (const field of view.value?.joinedFields ?? []) {
    const dot = field.name.indexOf('.');
    if (dot <= 0) {
      continue;
    }
    const prefix = field.name.slice(0, dot);
    const baseName = field.name.slice(dot + 1);
    const derivedKey = businessDisplayKeyOf({ ...field, name: baseName });
    if (derivedKey) {
      names.add(`${prefix}.${derivedKey}`);
    }
  }
  return names;
});
const SYSTEM_FIELD_KEYS = new Set(VIEW_SYSTEM_FIELDS.map((def) => def.key));

function isSystemFieldName(name: string): boolean {
  const dot = name.indexOf('.');
  return SYSTEM_FIELD_KEYS.has(dot > 0 ? name.slice(dot + 1) : name);
}

/**
 * 列是否可排序（显示排序箭头）：
 * - 自定义 API 数据源：所有可见列均可排（由自定义 API 自行排序）；
 * - single / join：标量业务列、系统字段与已 join 的 alias.field 可排；派生展示列与非标量列（子表/上传/富文本/签名等）不可排。
 */
function isColumnSortable(column: ViewColumn): boolean {
  if (isApi.value) {
    return true;
  }
  if (derivedFieldNames.value.has(column.field)) {
    return false;
  }
  if (isSystemFieldName(column.field)) {
    return true;
  }
  const field = fieldOf(column.field);
  return field !== undefined && isSortableViewFieldType(field.type);
}

/** 列头排序变化：更新排序状态并重新加载；取消排序后恢复默认列表头指示器 */
function handleTableSortChange(payload: { prop?: string | null; order?: string | null } | null): void {
  applySortChange(payload);
  if (!payload?.order) {
    restoreDefaultSortIndicator(tableRef.value);
  }
}
const IMPORT_DISABLED_HINT = '仅数据源为单表单的视图支持导入';
/** 自定义 API 数据源仅保留导入/导入模板/导出等数据交换按钮（导入禁用并提示），不显示表单行操作 */
const API_STANDARD_TOOLBAR_ACTIONS = new Set(['export', 'import', 'importTemplate']);

const searchItems = computed<ViewSearchItem[]>(() => view.value?.searchItems ?? []);

const visibleColumns = computed<ViewColumn[]>(() => {
  if (!view.value) {
    return [];
  }
  return view.value.columns.filter((column) => column.visible).sort((a, b) => a.order - b.order);
});

// 自定义 API 数据源无表单主体：不提供新增/编辑/删除等表单行操作
const selectionMode = computed<ViewSelectionMode>(() => view.value?.selectionMode ?? 'multi');
const multiSelection = computed(() => selectionMode.value === 'multi');
const selectionEnabled = computed(() => selectionMode.value !== 'none');
/** 工具栏按钮：位置为 toolbar 的按钮（新增始终位于工具栏；自定义 API 数据源无表单主体，不显示标准表单动作） */
const toolbarButtons = computed(() =>
  runtimeButtons.value.filter((button) => {
    if (button.position !== 'toolbar' && button.action !== 'add') {
      return false;
    }
    if (isApi.value && button.type === 'standard') {
      return API_STANDARD_TOOLBAR_ACTIONS.has(button.action ?? '');
    }
    return true;
  }),
);
/** 行操作按钮：位置为 row 的按钮 */
const rowButtons = computed(() =>
  runtimeButtons.value.filter(
    (button) => button.position === 'row' && button.action !== 'add' && !(isApi.value && button.type === 'standard'),
  ),
);
/** 操作列宽度按当前可见行按钮自适应（不设硬上限；按钮过宽时由 el-table 横向滚动承接） */
const rowActionsWidth = computed(() => estimateRowActionsWidth(rowButtons.value));
/** 组合/API 视图存在导入按钮时禁用并展示提示 */
const showImportDisabledHint = computed(
  () =>
    !isSingleSource.value &&
    toolbarButtons.value.some((button) => button.type === 'standard' && button.action === 'import'),
);

function toolbarButtonDisabled(button: ViewRuntimeButtonItem): boolean {
  return button.type === 'standard' && button.action === 'import' && !isSingleSource.value;
}

function toolbarButtonTitle(button: ViewRuntimeButtonItem): string | undefined {
  return toolbarButtonDisabled(button) ? IMPORT_DISABLED_HINT : undefined;
}

const DEPT_TREE_PROPS = { label: 'name', children: 'children' };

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
  for (const key of Object.keys(valuelessEnabled)) {
    delete valuelessEnabled[Number(key)];
  }
  for (const [index, item] of searchItems.value.entries()) {
    if (isValuelessOperator(item.operator)) {
      searchValues[index] = undefined;
      valuelessEnabled[index] = false;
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
    if (
      item.control === 'number' ||
      item.control === 'user' ||
      item.control === 'dept' ||
      item.control === 'relation' ||
      field?.type === 'number'
    ) {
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
      if (valuelessEnabled[index] === true) {
        filters.push({ field: item.field, operator: item.operator, value: null });
      }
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
      sortField: sortField.value,
      sortOrder: sortOrder.value,
    });
    records.value = result.list;
    total.value = result.total;
    page.value = result.page;
    pageSize.value = result.pageSize;
    selectedRows.value = [];
    singleSelectedKey.value = null;
  } catch (error) {
    dataError.value = error instanceof ApiError ? error.message : '数据加载失败，请稍后重试';
    records.value = [];
  } finally {
    dataLoading.value = false;
  }
}

/** 按搜索项控件按需加载候选项：部门树 / 关联表单记录（用户控件走远程搜索无需预下载） */
async function loadSearchOptions(loadedView: ViewItem): Promise<void> {
  for (const key of Object.keys(relationSearchOptions)) {
    delete relationSearchOptions[key];
  }
  const map: Record<string, FormField> = {};
  for (const field of form.value?.fields ?? []) {
    map[field.name] = field;
  }
  for (const field of loadedView.joinedFields ?? []) {
    map[field.name] = field;
  }
  let needDepts = false;
  const relationForms = new Map<number, string[]>();
  for (const item of loadedView.searchItems) {
    const field = map[item.field];
    if (item.control === 'dept') {
      needDepts = true;
    } else if (item.control === 'relation' && field?.targetFormId) {
      const names = relationForms.get(field.targetFormId) ?? [];
      names.push(item.field);
      relationForms.set(field.targetFormId, names);
    }
  }
  if (needDepts) {
    try {
      deptTree.value = await fetchFormDeptOptions();
    } catch {
      deptTree.value = [];
    }
  }
  for (const [targetFormId, names] of relationForms) {
    try {
      const options = await fetchFormRecordOptions(targetFormId);
      for (const name of names) {
        relationSearchOptions[name] = options;
      }
    } catch {
      for (const name of names) {
        relationSearchOptions[name] = [];
      }
    }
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
    pageSize.value = tablePrefs.getPageSize(loadedView.pageSize);
    resetSort();
    appliedFilters.value = [];
    resetSearchValues();
    await loadSearchOptions(loadedView);
    try {
      runtimeButtons.value = await fetchViewRuntimeButtons(loadedView.id, props.menu.id);
    } catch {
      runtimeButtons.value = [];
    }
    await loadData();
    // 脚本 api.openView(viewId, { recordId, readOnly? }) 窗口参数：加载完成后直接打开目标记录的编辑/只读子标签
    const targetRecordId = props.recordId;
    if (
      !autoOpenedRecord &&
      view.value?.formId !== null &&
      view.value?.formId !== undefined &&
      typeof targetRecordId === 'number' &&
      Number.isInteger(targetRecordId) &&
      targetRecordId > 0
    ) {
      autoOpenedRecord = true;
      desktop.openFormTab(props.menu.id, view.value.formId, form.value?.name ?? view.value.formName ?? '', {
        recordId: targetRecordId,
        permissionMenuId: props.menu.id,
        readOnly: props.readOnly === true,
        viewEdit: props.readOnly !== true,
      });
    }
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
  tablePrefs.savePageSize(nextSize);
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
    viewEdit: true,
  });
}

/** 查看行操作：只读打开表单子标签 */
function openView(record: FormRecordItem): void {
  if (!view.value || !form.value || view.value.formId === null) {
    return;
  }
  desktop.openFormTab(props.menu.id, view.value.formId, form.value.name, {
    recordId: record.id,
    permissionMenuId: props.menu.id,
    readOnly: true,
  });
}

/** 勾选单元格（多选复选框列 / 单选 radio 列）选择器：用于双击冲突处理 */
const SELECTION_CELL_SELECTOR = '.el-table-column--selection, .view-row-radio, .el-checkbox, .el-radio';
/** 行双击不打开详情的区域：勾选单元格与行操作按钮（行按钮自身点击语义优先） */
const ROW_DBLCLICK_IGNORE_SELECTOR = `${SELECTION_CELL_SELECTOR}, .row-actions, button, a, input`;

/**
 * 双击的第二次点击落在勾选单元格内时拦截（捕获阶段先于 Element Plus 勾选控件），
 * 避免双击触发两次勾选/取消勾选（#81）；单击与数据单元格点击不受影响。
 */
function handleTableClickCapture(event: MouseEvent): void {
  if (event.detail < 2) {
    return;
  }
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (!target?.closest('[data-testid="view-runtime-table"]')) {
    return;
  }
  if (!target.closest(SELECTION_CELL_SELECTOR)) {
    return;
  }
  event.stopPropagation();
  event.preventDefault();
}

/** 行双击：打开该记录的查看（只读）详情（沿用查看行操作语义）；勾选单元格与行操作按钮内的双击不触发 */
function handleRowDblClick(row: FormRecordItem, column: { type?: string } | null, event: MouseEvent): void {
  const target = event?.target instanceof HTMLElement ? event.target : null;
  if (target?.closest(ROW_DBLCLICK_IGNORE_SELECTOR)) {
    return;
  }
  if (column?.type === 'selection') {
    return;
  }
  openView(row);
}

async function handleDelete(record: FormRecordItem): Promise<void> {
  if (!view.value || view.value.formId === null) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除记录 #${record.id} 吗？删除后列表将不再显示该记录，可在回收站中恢复。`,
      '删除记录',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
      },
    );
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

/** 批量删除所选记录（内置批量删除/删除按钮作用于所选记录，逐条软删并携带视图菜单 X-Menu-Id） */
async function batchDeleteSelected(): Promise<void> {
  if (!view.value || view.value.formId === null) {
    return;
  }
  const rows = [...selectedRows.value];
  if (rows.length === 0) {
    ElMessage.warning('请先选择要删除的记录');
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${rows.length} 条记录吗？删除后列表将不再显示这些记录，可在回收站中恢复。`,
      '批量删除',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
      },
    );
  } catch {
    return;
  }
  try {
    for (const row of rows) {
      await deleteRecord(view.value.formId, row.id, { menuId: props.menu.id });
    }
    ElMessage.success(`已删除 ${rows.length} 条记录`);
    if (rows.length >= records.value.length && page.value > 1) {
      page.value -= 1;
    }
    await loadData();
  } catch (error) {
    const message = error instanceof ApiError ? error.message : '批量删除失败，请稍后重试';
    dataError.value = message;
    ElMessage.error(message);
  }
}

/** 表格勾选变化：多选模式同步视图 api.getSelectedRows 数据源 */
function handleSelectionChange(rows: FormRecordItem[]): void {
  if (selectionMode.value !== 'multi') {
    return;
  }
  selectedRows.value = rows;
}

/** 单选模式：选中行（el-radio 变化） */
function handleSingleSelect(row: FormRecordItem): void {
  singleSelectedKey.value = rowKeyOf(row);
  selectedRows.value = [row];
}

/** 清除勾选：清空已选行与表格选择状态 */
function clearSelection(): void {
  selectedRows.value = [];
  singleSelectedKey.value = null;
  tableRef.value?.clearSelection?.();
}

/** 脚本内 openForm(target, params?)：在当前视图窗口打开表单运行时子标签（入口菜单按目标表单解析，不把当前视图菜单错配给其它表单） */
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
  const permissionMenuId = await resolveActionMenuId({
    menus: desktop.menus,
    targetFormId: targetId,
    editing: recordId !== null,
    explicitPermissionMenuId: params.permissionMenuId,
    currentMenuId: props.menu.id,
    hasButton: (code) => auth.hasButton(code),
  });
  desktop.openFormTab(props.menu.id, targetId, targetForm.name, {
    recordId,
    permissionMenuId,
  });
}

/** 脚本内 openView(target, params?)：按视图对应的桌面菜单打开视图窗口（当前用户可见菜单内查找）；recordId/readOnly 经窗口参数传递 */
function openViewFromScript(rawTarget: unknown, rawParams?: unknown): void {
  const targetViewId = typeof rawTarget === 'number' ? rawTarget : Number(String(rawTarget ?? '').trim());
  if (!Number.isInteger(targetViewId) || targetViewId <= 0) {
    throw new Error('openView 需要合法的目标视图 ID');
  }
  const menu = desktop.menus.find((item) => item.contentType === 'view' && Number(item.target) === targetViewId);
  if (!menu) {
    throw new Error(`未找到目标视图（ID：${targetViewId}）对应的桌面菜单`);
  }
  const params = rawParams && typeof rawParams === 'object' ? (rawParams as Record<string, unknown>) : {};
  const rawRecordId = params.recordId;
  const recordId =
    typeof rawRecordId === 'number' && Number.isInteger(rawRecordId) && rawRecordId > 0 ? rawRecordId : null;
  if (recordId === null) {
    desktop.openMenu(menu.id);
    return;
  }
  desktop.openMenu(menu.id, { recordId, readOnly: params.readOnly === true });
}

/** 视图自定义按钮点击：执行事件脚本（`function onClick($inject){...}`，$inject={api,ctx}）；兼容旧按钮 script */
async function handleCustomButtonClick(button: ViewRuntimeButtonItem, row?: FormRecordItem): Promise<void> {
  if (!auth.hasButton(button.code)) {
    return;
  }
  const clickScript = button.events?.click?.trim() ?? '';
  const legacyScript = button.script?.trim() ?? '';
  if (!clickScript && !legacyScript) {
    ElMessage.info('该按钮未配置事件脚本');
    return;
  }
  const api = buildViewScriptApi({
    menuId: props.menu.id,
    user: auth.user,
    getSelectedRows: () => (row ? [{ ...row }] : selectedRows.value.map((item) => ({ ...item }))),
    refresh: () => loadData(),
    openForm: (target, params) => openFormFromScript(target, params),
    openView: (target, params) => openViewFromScript(target, params),
  });
  const ctx = buildViewScriptCtx({ menuId: props.menu.id, user: auth.user });
  if (clickScript) {
    await executeEventScript(clickScript, api, ctx, { label: `按钮「${button.label}」` });
    return;
  }
  await executeUserScript(legacyScript, api, ctx, { label: `按钮「${button.label}」` });
}

/** 工具栏按钮 testid（内联自定义按钮 view-custom-button-<key>；旧兼容自定义按钮 view-custom-button-<code>；新增 view-add-btn） */
function toolbarButtonTestId(button: ViewRuntimeButtonItem): string {
  if (button.type === 'custom') {
    return `view-custom-button-${button.key ?? button.code}`;
  }
  if (button.action === 'add') {
    return 'view-add-btn';
  }
  return `view-toolbar-btn-${button.action ?? button.code}`;
}

/** 行操作按钮 testid（内联自定义按钮 view-row-custom-button-<key>；旧兼容自定义按钮 view-row-custom-button-<code>；编辑/删除 view-row-edit-btn / view-row-delete-btn，查看 view-row-view-btn） */
function rowButtonTestId(button: ViewRuntimeButtonItem): string {
  if (button.type === 'custom') {
    return `view-row-custom-button-${button.key ?? button.code}`;
  }
  if (button.action === 'edit') {
    return 'view-row-edit-btn';
  }
  if (button.action === 'delete') {
    return 'view-row-delete-btn';
  }
  if (button.action === 'view') {
    return 'view-row-view-btn';
  }
  return `view-row-btn-${button.action ?? button.code}`;
}

function rowButtonType(button: ViewRuntimeButtonItem): 'primary' | 'danger' {
  return button.action === 'delete' || button.action === 'batchDelete' ? 'danger' : 'primary';
}

/** 打开导入弹窗：仅单表单视图可用 */
function openImportDialog(): void {
  if (!isSingleSource.value) {
    ElMessage.warning(IMPORT_DISABLED_HINT);
    return;
  }
  importFile.value = null;
  importError.value = '';
  importResult.value = null;
  importDialogVisible.value = true;
}

function handleImportDialogOpened(): void {
  if (importFileInput.value) {
    importFileInput.value.value = '';
  }
}

function handleImportFileChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  importFile.value = input.files && input.files.length > 0 ? input.files[0] : null;
  importError.value = '';
  importResult.value = null;
}

/** 提交导入：全量校验通过才整批写入；存在错误行时保留弹窗展示行号与原因且不刷新数据 */
async function handleImportSubmit(): Promise<void> {
  if (!view.value || importing.value) {
    return;
  }
  importError.value = '';
  importResult.value = null;
  const file = importFile.value;
  if (!file) {
    importError.value = '请选择要导入的 .xlsx 文件';
    return;
  }
  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    importError.value = '仅支持导入 .xlsx 文件';
    return;
  }
  importing.value = true;
  try {
    const result = await importView(view.value.id, file, { menuId: props.menu.id });
    importResult.value = result;
    if (result.errors.length > 0) {
      ElMessage.warning(`导入校验未通过：${result.errors.length} 行存在错误，未写入任何数据`);
      return;
    }
    ElMessage.success(`已导入 ${result.imported} 条记录`);
    importDialogVisible.value = false;
    page.value = 1;
    await loadData();
  } catch (error) {
    importError.value = error instanceof ApiError ? error.message : '导入失败，请稍后重试';
  } finally {
    importing.value = false;
  }
}

/** 导出当前筛选条件下的全部匹配行（服务端生成 xlsx） */
async function handleExport(): Promise<void> {
  if (!view.value || exportLoading.value) {
    return;
  }
  exportLoading.value = true;
  dataError.value = '';
  try {
    const blob = await exportView(view.value.id, {
      filters: appliedFilters.value,
      menuId: props.menu.id,
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${view.value.name}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    ElMessage.success('导出成功');
  } catch (error) {
    const message = error instanceof ApiError ? error.message : '导出失败，请稍后重试';
    dataError.value = message;
    ElMessage.error(message);
  } finally {
    exportLoading.value = false;
  }
}

/** 下载导入模板：站内文件通过 download 属性直接下载；外部 URL 新窗口打开/触发下载 */
function handleImportTemplate(button: ViewRuntimeButtonItem): void {
  const url = (button.templateUrl ?? '').trim();
  if (!url) {
    ElMessage.warning('该按钮未配置模板地址');
    return;
  }
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  if (/^https?:\/\//i.test(url)) {
    link.target = '_blank';
  } else {
    link.download = `${button.label || '导入模板'}.xlsx`;
  }
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** 执行运行时按钮：标准按钮内置语义（新增/编辑/查看/删除/批量删除/导入/导出/导入模板），自定义按钮执行脚本 */
function handleRuntimeButtonClick(button: ViewRuntimeButtonItem, row?: FormRecordItem): void {
  if (!auth.hasButton(button.code)) {
    return;
  }
  if (button.type === 'custom') {
    void handleCustomButtonClick(button, row);
    return;
  }
  const target = row ?? (selectedRows.value.length === 1 ? selectedRows.value[0] : null);
  switch (button.action) {
    case 'add':
      openCreate();
      return;
    case 'edit':
      if (!target) {
        ElMessage.warning('请先选择一条要编辑的记录');
        return;
      }
      openEdit(target);
      return;
    case 'view':
      if (!target) {
        ElMessage.warning('请先选择一条要查看的记录');
        return;
      }
      openView(target);
      return;
    case 'delete':
      if (row) {
        void handleDelete(row);
      } else {
        void batchDeleteSelected();
      }
      return;
    case 'batchDelete':
      void batchDeleteSelected();
      return;
    case 'import':
      openImportDialog();
      return;
    case 'export':
      void handleExport();
      return;
    case 'importTemplate':
      handleImportTemplate(button);
      return;
    default:
      ElMessage.info(`按钮「${button.label}」暂未支持该动作`);
  }
}

/** 表单子标签保存成功后刷新列表（新增的记录不在当前页时回到第 1 页） */
function onTabSaved(detail: TabSavedDetail): void {
  if (!view.value || detail.formId !== view.value.formId) {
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
    @click.capture="handleTableClickCapture"
  >
    <div v-if="loading" class="runtime-loading" data-testid="view-runtime-loading">加载中…</div>
    <div v-else-if="loadError" class="runtime-load-error" data-testid="view-runtime-load-error">
      <p>{{ loadError }}</p>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>
    <template v-else-if="view && (form || isApi)">
      <header class="runtime-header">
        <strong class="runtime-view-name" data-testid="view-runtime-name">{{ view.name }}</strong>
        <el-button
          v-for="button in toolbarButtons"
          :key="button.configId"
          :type="button.action === 'add' ? 'primary' : undefined"
          size="small"
          class="view-toolbar-button"
          :class="{ 'view-custom-button': button.type === 'custom' }"
          :disabled="toolbarButtonDisabled(button)"
          :loading="button.action === 'export' && exportLoading"
          :title="toolbarButtonTitle(button)"
          :data-testid="toolbarButtonTestId(button)"
          :data-button-id="button.buttonId"
          @click="handleRuntimeButtonClick(button)"
        >
          <MenuIcon v-if="button.icon" :icon="button.icon" icon-type="element" class="view-custom-button-icon" />
          <span>{{ button.label }}</span>
        </el-button>
        <span v-if="showImportDisabledHint" class="import-disabled-hint" data-testid="view-import-disabled-hint">
          {{ IMPORT_DISABLED_HINT }}
        </span>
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
          <span v-if="isValuelessOperator(item.operator)" class="search-novalue-wrap">
            <span class="search-no-value" :data-testid="`view-search-novalue-${item.field}`"> 无需填写 </span>
            <el-switch
              v-model="valuelessEnabled[index]"
              size="small"
              class="search-novalue-switch"
              :data-testid="`view-search-novalue-enable-${item.field}`"
              aria-label="启用该为空或不为空筛选"
            />
            <span class="search-novalue-label">启用筛选</span>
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
            v-else-if="item.control === 'select' || item.control === 'multiSelect'"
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
          <UserPickerTrigger
            v-else-if="item.control === 'user'"
            v-model="searchValues[index]"
            placeholder="请选择用户"
            class="search-control"
            :testid="`view-search-user-${item.field}`"
          />
          <el-tree-select
            v-else-if="item.control === 'dept'"
            v-model="searchValues[index]"
            :data="deptTree"
            node-key="id"
            :props="DEPT_TREE_PROPS"
            check-strictly
            default-expand-all
            :render-after-expand="false"
            filterable
            clearable
            size="small"
            placeholder="请选择部门"
            class="search-control"
            :data-testid="`view-search-dept-${item.field}`"
          />
          <el-select
            v-else-if="item.control === 'relation'"
            v-model="searchValues[index]"
            size="small"
            clearable
            filterable
            placeholder="请选择关联记录"
            class="search-control"
            :data-testid="`view-search-relation-${item.field}`"
          >
            <el-option
              v-for="option in relationSearchOptions[item.field] ?? []"
              :key="option.id"
              :label="option.title"
              :value="option.id"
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
        ref="tableRef"
        v-loading="dataLoading"
        :data="records"
        :row-key="rowKeyOf"
        :default-sort="defaultSort"
        size="small"
        border
        :empty-text="dataLoading ? '加载中…' : '暂无数据'"
        data-testid="view-runtime-table"
        @selection-change="handleSelectionChange"
        @row-dblclick="handleRowDblClick"
        @header-dragend="tablePrefs.handleHeaderDragend"
        @sort-change="handleTableSortChange"
      >
        <el-table-column v-if="multiSelection" type="selection" width="44" fixed="left" />
        <el-table-column v-else-if="selectionEnabled" width="44" align="center" fixed="left">
          <template #default="{ row }">
            <el-radio
              :model-value="singleSelectedKey"
              :value="rowKeyOf(row)"
              class="view-row-radio"
              data-testid="view-row-radio"
              @change="handleSingleSelect(row)"
            />
          </template>
        </el-table-column>
        <el-table-column
          v-for="column in visibleColumns"
          :key="column.field"
          :prop="column.field"
          :column-key="column.field"
          :label="columnTitle(column)"
          :sortable="isColumnSortable(column) ? 'custom' : false"
          :sort-orders="sortOrdersFor(column.field)"
          :width="tablePrefs.columnWidth(column.field) ?? column.width ?? undefined"
          :min-width="(tablePrefs.columnWidth(column.field) ?? column.width) ? undefined : 120"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span :data-testid="`view-cell-${column.field}`">{{ formatCell(column, row) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          v-if="rowButtons.length > 0"
          label="操作"
          :width="rowActionsWidth"
          align="center"
          fixed="right"
        >
          <template #default="{ row }">
            <div class="row-actions">
              <el-button
                v-for="button in rowButtons"
                :key="button.configId"
                size="small"
                link
                :type="rowButtonType(button)"
                :data-testid="rowButtonTestId(button)"
                :data-button-id="button.buttonId"
                @click="handleRuntimeButtonClick(button, row)"
              >
                <MenuIcon v-if="button.icon" :icon="button.icon" icon-type="element" class="view-custom-button-icon" />
                <span>{{ button.label }}</span>
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <div class="runtime-footer">
        <div v-if="selectionEnabled" class="selection-summary" data-testid="view-selection-summary">
          <span>已选 {{ selectedRows.length }} 项</span>
          <el-button
            size="small"
            link
            type="primary"
            :disabled="selectedRows.length === 0"
            data-testid="view-selection-clear"
            @click="clearSelection"
          >
            清除勾选
          </el-button>
        </div>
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
      </div>
    </template>

    <el-dialog
      v-model="importDialogVisible"
      title="导入数据"
      width="520px"
      append-to-body
      :close-on-click-modal="false"
      @opened="handleImportDialogOpened"
    >
      <div class="import-dialog" data-testid="view-import-dialog">
        <p class="import-hint">
          上传 .xlsx 文件，按表头列名匹配表单字段；全部校验通过后整批新增记录，存在错误行则整体不写入并列出错误原因。
        </p>
        <input
          ref="importFileInput"
          type="file"
          accept=".xlsx"
          class="import-file-input"
          data-testid="view-import-file"
          @change="handleImportFileChange"
        />
        <el-alert
          v-if="importError"
          :title="importError"
          type="error"
          show-icon
          :closable="false"
          class="import-alert"
          data-testid="view-import-error"
        />
        <div
          v-if="importResult && importResult.errors.length > 0"
          class="import-errors"
          data-testid="view-import-errors"
        >
          <p class="import-errors-title">
            共 {{ importResult.errors.length }} 行存在错误，本次未写入任何数据（文件共
            {{ importResult.total }} 行数据）：
          </p>
          <ul class="import-errors-list">
            <li v-for="item in importResult.errors" :key="item.row" data-testid="view-import-error-row">
              第 {{ item.row }} 行：{{ item.message }}
            </li>
          </ul>
        </div>
      </div>
      <template #footer>
        <el-button size="small" @click="importDialogVisible = false">取消</el-button>
        <el-button
          size="small"
          type="primary"
          :loading="importing"
          data-testid="view-import-submit"
          @click="handleImportSubmit"
        >
          开始导入
        </el-button>
      </template>
    </el-dialog>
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

.view-runtime .row-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  white-space: nowrap;
}

.view-runtime .row-actions :deep(.el-button + .el-button) {
  margin-left: 0;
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

.search-novalue-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.search-novalue-label {
  font-size: 11px;
  color: var(--lc-text-3);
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

.runtime-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.selection-summary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.runtime-pagination {
  display: flex;
  justify-content: flex-end;
  margin-left: auto;
  padding-top: 2px;
}

.import-disabled-hint {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.import-dialog {
  display: flex;
  flex-direction: column;
  gap: 10px;
  user-select: text;
}

.import-hint {
  margin: 0;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.import-file-input {
  font-size: 13px;
}

.import-alert {
  margin: 0;
}

.import-errors {
  border: 1px solid var(--lc-danger);
  border-radius: var(--lc-radius-lg);
  padding: 8px 10px;
  background: var(--lc-surface);
}

.import-errors-title {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--lc-danger);
}

.import-errors-list {
  margin: 0;
  padding-left: 18px;
  max-height: 200px;
  overflow: auto;
  font-size: 12px;
  color: var(--lc-text);
}

.import-errors-list li {
  margin: 2px 0;
}
</style>

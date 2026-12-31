<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  deleteDraft,
  fetchCcRecords,
  fetchDoneTasks,
  fetchDrafts,
  fetchStartedInstances,
  fetchTodoTasks,
  withdrawInstance,
  type WorkbenchQuery,
} from '@/api/flows';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import {
  useColumnSort,
  type ColumnSortHandle,
  type ElTableSortChange,
  type TableSortHandle,
} from '@/composables/useColumnSort';
import { DEFAULT_LIST_PAGE_SIZE, useTablePrefs, type TablePrefsHandle } from '@/composables/useTablePrefs';
import { useDesktopStore } from '@/stores/desktop';
import type {
  FlowCcItem,
  FlowDoneItem,
  FlowDraftItem,
  FlowInstanceItem,
  FlowStartedItem,
  FlowTodoItem,
  ListPage,
  MenuItem,
} from '@/types/api';
import { flowActionLabel, flowStatusLabel } from './flow-format';

/**
 * 工作台（内置菜单 flow-center 窗口，名称「工作台」）：我的待办 / 我的已办 / 我发起的 / 抄送我的 / 草稿 五个页签。
 * - 顶部搜索框与「搜索」「重置」按钮作用于当前页签列表（后端 keyword：记录标题 / 流程名称 / 节点名称；草稿按标题 / 表单名）：
 *   搜索按当前关键词查询当前页签，重置清空关键词并重新加载；输入停止 300ms 自动查询（回车立即查询）；
 *   切换页签保留搜索词并按当前搜索词重新查询；
 * - 五个页签均为服务端分页（默认每页 10 条，可选 10/20/50/100，统一分页组件与 `{ list, total, page, pageSize }` 形状），
 *   页签标题显示过滤后的总条数；处理待办/撤回/删除草稿等操作后刷新当前页与计数（当前页越界时回到最后一页）；
 *   各页签表格的列宽拖拽与每页条数按「用户 + 表身份」本地记忆（`builtin:flow-center:<tab>`，票 #98），页签之间互不影响；
 * - 五个页签列表接入共享列排序底座（ADR-0026）：默认按记录创建时间倒序（最新在前），点击可排序列头升序 / 降序 / 取消回默认，
 *   排序状态不持久化；排序变化回到第 1 页并按 `sortField` / `sortOrder` 重新查询（后端按页签白名单校验，非法字段/方向 400）；
 * - 待办「处理」与已办/我发起的/抄送我的「查看详情」统一在当前窗口打开记录只读详情子标签（「查看：表单名」，
 *   与视图「查看」一致：表单运行时只读详情，按当前用户身份显示当前节点审批按钮、转交、撤回、重新提交）；
 * - 待办审批人可在只读详情页同意/退回（当前节点出线按钮）或转交其他启用用户；审批出线开启「启用审批备注」时点击对应按钮先弹备注输入框（转交沿用详情聚合开关）；
 * - 发起人可在「我发起的」中撤回当前节点尚无处理记录的审批中实例（按列表项动作能力字段 capabilities.withdrawInstance 显示「撤回」），被驳回/已撤回的实例可「重新提交」（列表按钮打开表单窗口编辑记录，只读详情页操作区亦可重新提交）；
 * - 「抄送我的」列出抄送给当前用户的抄送记录，可只读打开记录详情（无审批处理面板）；
 * - 「草稿」列出当前用户创建、所属表单绑定流程且 flow_status=none 的记录：可在本窗口内标签页打开继续编辑
 *   （可继续保存草稿或提交审批，保存/提交成功后子标签自动关闭并刷新各页签），也可删除本人草稿。
 */
const props = defineProps<{
  menu: MenuItem;
  /** 所属窗口的菜单 id（窗口内子标签保存/提交后按窗口通知刷新，缺省为当前菜单 id） */
  windowMenuId?: number;
}>();

const desktopStore = useDesktopStore();

type CenterTab = 'todo' | 'done' | 'started' | 'cc' | 'drafts';

/** 单个页签的分页状态：列表、过滤后总数与当前页码/每页条数 */
interface TabPage<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * 五个页签各自的表格本地偏好（票 #98 补 #75 覆盖缺口）：列宽拖拽与 pageSize 按「用户 + 表身份」
 * 记忆（`builtin:flow-center:<tab>`），页签之间互不影响。
 */
const tablePrefs: Record<CenterTab, TablePrefsHandle> = {
  todo: useTablePrefs('builtin:flow-center:todo'),
  done: useTablePrefs('builtin:flow-center:done'),
  started: useTablePrefs('builtin:flow-center:started'),
  cc: useTablePrefs('builtin:flow-center:cc'),
  drafts: useTablePrefs('builtin:flow-center:drafts'),
};

function emptyTabPage<T>(tab: CenterTab): TabPage<T> {
  return { list: [], total: 0, page: 1, pageSize: tablePrefs[tab].getPageSize(DEFAULT_LIST_PAGE_SIZE) };
}

const activeTab = ref<CenterTab>('todo');
const loading = ref(false);
const loadError = ref('');
const todoTab = reactive<TabPage<FlowTodoItem>>(emptyTabPage<FlowTodoItem>('todo'));
const doneTab = reactive<TabPage<FlowDoneItem>>(emptyTabPage<FlowDoneItem>('done'));
const startedTab = reactive<TabPage<FlowStartedItem>>(emptyTabPage<FlowStartedItem>('started'));
const ccTab = reactive<TabPage<FlowCcItem>>(emptyTabPage<FlowCcItem>('cc'));
const draftsTab = reactive<TabPage<FlowDraftItem>>(emptyTabPage<FlowDraftItem>('drafts'));

/** 顶部搜索词：作用于当前页签列表，切换页签保留并重新查询 */
const keyword = ref('');
let keywordTimer: ReturnType<typeof setTimeout> | null = null;
/** 加载序号：仅最后一次查询的结果生效，避免慢响应覆盖新结果 */
let loadSeq = 0;

/** 正在撤回的实例 id（防重复点击） */
const withdrawingId = ref<number | null>(null);
/** 正在删除的草稿键（formId:recordId，防重复点击） */
const deletingDraftKey = ref<string | null>(null);

/** 五个页签表格实例（取消排序回默认后恢复默认列排序指示器） */
const todoTableRef = ref<TableSortHandle | null>(null);
const doneTableRef = ref<TableSortHandle | null>(null);
const startedTableRef = ref<TableSortHandle | null>(null);
const ccTableRef = ref<TableSortHandle | null>(null);
const draftsTableRef = ref<TableSortHandle | null>(null);

/**
 * 列排序状态（ADR-0026，五个页签各自独立）：默认 createdAt 倒序（最新在前），点击列头 asc → desc → 取消回默认；
 * 不持久化（刷新/重新进入恢复默认）。排序变化回到该页签第 1 页并按新排序重新加载（服务端白名单排序）。
 */
function createTabSort(tab: CenterTab): ColumnSortHandle {
  return useColumnSort({
    onChange: () => {
      pageStateOf(tab).page = 1;
      void loadTab(tab);
    },
  });
}

const todoSort = createTabSort('todo');
const doneSort = createTabSort('done');
const startedSort = createTabSort('started');
const ccSort = createTabSort('cc');
const draftsSort = createTabSort('drafts');
const tabSorts: Record<CenterTab, ColumnSortHandle> = {
  todo: todoSort,
  done: doneSort,
  started: startedSort,
  cc: ccSort,
  drafts: draftsSort,
};
const { defaultSort: todoDefaultSort } = todoSort;
const { defaultSort: doneDefaultSort } = doneSort;
const { defaultSort: startedDefaultSort } = startedSort;
const { defaultSort: ccDefaultSort } = ccSort;
const { defaultSort: draftsDefaultSort } = draftsSort;

function tableHandleOf(tab: CenterTab): TableSortHandle | null {
  if (tab === 'todo') return todoTableRef.value;
  if (tab === 'done') return doneTableRef.value;
  if (tab === 'started') return startedTableRef.value;
  if (tab === 'cc') return ccTableRef.value;
  return draftsTableRef.value;
}

/** 页签列头排序变化：更新该页签排序状态并重新加载；取消排序后恢复默认列表头指示器 */
function handleTabSortChange(tab: CenterTab, payload: ElTableSortChange | null): void {
  const sort = tabSorts[tab];
  sort.handleSortChange(payload);
  if (!payload?.order) {
    sort.restoreDefaultSortIndicator(tableHandleOf(tab));
  }
}

function keywordText(): string {
  return keyword.value.trim();
}

function clearKeywordTimer(): void {
  if (keywordTimer) {
    clearTimeout(keywordTimer);
    keywordTimer = null;
  }
}

function draftKey(row: { formId: number; recordId: number }): string {
  return `${row.formId}:${row.recordId}`;
}

function centerErrorText(error: unknown): string {
  return error instanceof ApiError || error instanceof Error ? error.message : '工作台数据加载失败，请稍后重试';
}

type TabPageHandle = Pick<TabPage<unknown>, 'page' | 'pageSize'>;

/** 按页签取页码状态（翻页 / 切换每页条数时使用） */
function pageStateOf(tab: CenterTab): TabPageHandle {
  if (tab === 'todo') return todoTab;
  if (tab === 'done') return doneTab;
  if (tab === 'started') return startedTab;
  if (tab === 'cc') return ccTab;
  return draftsTab;
}

/** 所有页签回到第 1 页（搜索词变化后各页签从第一页查看） */
function resetPages(): void {
  todoTab.page = 1;
  doneTab.page = 1;
  startedTab.page = 1;
  ccTab.page = 1;
  draftsTab.page = 1;
}

/**
 * 按页签当前页码/每页条数与当前搜索词拉取一页；当前页因处理/删除/过滤而越界（空列表但仍有数据）时
 * 回到最后一页再取。结果由调用方在加载序号校验后写回页签状态（避免过期响应覆盖新结果）。
 */
async function fetchPage<T>(
  tab: CenterTab,
  state: TabPage<T>,
  fetcher: (query: WorkbenchQuery) => Promise<ListPage<T>>,
): Promise<{ list: T[]; total: number; page: number }> {
  const sort = tabSorts[tab].sortQuery.value;
  const query: WorkbenchQuery = {
    keyword: keywordText(),
    page: state.page,
    pageSize: state.pageSize,
    sortField: sort.sortField,
    sortOrder: sort.sortOrder,
  };
  let result = await fetcher(query);
  let page = state.page;
  if (result.list.length === 0 && result.total > 0 && page > 1) {
    page = Math.max(1, Math.ceil(result.total / state.pageSize));
    result = await fetcher({ ...query, page });
  }
  return { list: result.list, total: result.total, page };
}

function applyPage<T>(state: TabPage<T>, result: { list: T[]; total: number; page: number }): void {
  state.list = result.list;
  state.total = result.total;
  state.page = result.page;
}

/** 刷新全部页签（初始加载、审批处理/撤回/子标签保存后）：各页签按当前页码与当前搜索词查询，计数同步刷新 */
async function loadAll(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  loadError.value = '';
  try {
    const [todo, done, started, cc, drafts] = await Promise.all([
      fetchPage('todo', todoTab, fetchTodoTasks),
      fetchPage('done', doneTab, fetchDoneTasks),
      fetchPage('started', startedTab, fetchStartedInstances),
      fetchPage('cc', ccTab, fetchCcRecords),
      fetchPage('drafts', draftsTab, fetchDrafts),
    ]);
    if (seq !== loadSeq) return;
    applyPage(todoTab, todo);
    applyPage(doneTab, done);
    applyPage(startedTab, started);
    applyPage(ccTab, cc);
    applyPage(draftsTab, drafts);
  } catch (error) {
    if (seq !== loadSeq) return;
    loadError.value = centerErrorText(error);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

/** 仅按当前搜索词与当前页码重新查询指定页签（搜索、切换页签、翻页时使用） */
async function loadTab(tab: CenterTab): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  loadError.value = '';
  try {
    if (tab === 'todo') {
      const result = await fetchPage('todo', todoTab, fetchTodoTasks);
      if (seq === loadSeq) applyPage(todoTab, result);
    } else if (tab === 'done') {
      const result = await fetchPage('done', doneTab, fetchDoneTasks);
      if (seq === loadSeq) applyPage(doneTab, result);
    } else if (tab === 'started') {
      const result = await fetchPage('started', startedTab, fetchStartedInstances);
      if (seq === loadSeq) applyPage(startedTab, result);
    } else if (tab === 'cc') {
      const result = await fetchPage('cc', ccTab, fetchCcRecords);
      if (seq === loadSeq) applyPage(ccTab, result);
    } else {
      const result = await fetchPage('drafts', draftsTab, fetchDrafts);
      if (seq === loadSeq) applyPage(draftsTab, result);
    }
  } catch (error) {
    if (seq !== loadSeq) return;
    loadError.value = centerErrorText(error);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

/** 立即按当前搜索词查询当前页签（搜索按钮 / 回车）：各页签回到第 1 页 */
function runSearch(): void {
  clearKeywordTimer();
  resetPages();
  void loadTab(activeTab.value);
}

/** 重置：清空关键词并立即重新加载当前页签（回到第 1 页） */
function handleReset(): void {
  keyword.value = '';
  clearKeywordTimer();
  runSearch();
}

// 输入防抖：停止输入 300ms 后按当前搜索词重新查询当前页签；同步监听以便重置清空后立即取消防抖计时
watch(
  keyword,
  () => {
    clearKeywordTimer();
    keywordTimer = setTimeout(() => {
      keywordTimer = null;
      resetPages();
      void loadTab(activeTab.value);
    }, 300);
  },
  { flush: 'sync' },
);

/** 切换页签：保留搜索词并按当前搜索词查询目标页签（保持该页签当前页码） */
function handleTabChange(name: string | number): void {
  void loadTab(name as CenterTab);
}

function handlePageChange(tab: CenterTab, page: number): void {
  pageStateOf(tab).page = page;
  void loadTab(tab);
}

function handlePageSizeChange(tab: CenterTab, size: number): void {
  const state = pageStateOf(tab);
  state.pageSize = size;
  tablePrefs[tab].savePageSize(size);
  state.page = 1;
  void loadTab(tab);
}

/**
 * 打开记录只读详情子标签（与视图「查看」一致）：当前工作台窗口内「查看：表单名」→ 表单运行时只读详情；
 * 当前待办审批人/发起人的流程按钮由详情页按当前用户身份显示，处理成功后经标签上下文通知刷新工作台各页签。
 */
function openReadOnlyDetail(row: { formId: number; formName: string; recordId: number }): void {
  desktopStore.openRecordDetail(row, props.menu.id);
}

/** 撤回：发起人撤回流程实例（按列表项能力字段 capabilities.withdrawInstance 显示入口，服务端执行时再次校验） */
async function handleWithdraw(instance: FlowInstanceItem): Promise<void> {
  if (withdrawingId.value !== null) return;
  withdrawingId.value = instance.id;
  loadError.value = '';
  try {
    await withdrawInstance(instance.id);
    ElMessage.success('流程已撤回');
    await loadAll();
  } catch (error) {
    loadError.value = error instanceof ApiError || error instanceof Error ? error.message : '撤回失败，请稍后重试';
  } finally {
    withdrawingId.value = null;
  }
}

/** 重新提交：优先打开表单菜单窗口（携带 recordId 进入编辑模式）；否则在本窗口打开表单子标签编辑记录 */
function handleResubmit(instance: FlowInstanceItem): void {
  const formMenu = desktopStore.formMenusFor(instance.formId)[0];
  if (formMenu) {
    desktopStore.openMenu(formMenu.id, { recordId: instance.recordId });
    return;
  }
  desktopStore.openFormTab(props.menu.id, instance.formId, instance.formName, { recordId: instance.recordId });
}

/**
 * 打开草稿继续编辑：在本窗口内打开表单子标签（携带 recordId 回填草稿）；
 * 写记录入口与提交审批菜单 id 由后端按当前用户可用菜单解析（优先表单菜单，其次有对应按钮权限的视图菜单），
 * 随子标签携带（X-Menu-Id / submit 按钮权限校验）；无可用菜单时为 null，由后端按权限自然拒绝。
 */
function openDraft(draft: FlowDraftItem): void {
  desktopStore.openFormTab(props.menu.id, draft.formId, draft.formName, {
    recordId: draft.recordId,
    permissionMenuId: draft.permissionMenuId,
    submitMenuId: draft.submitMenuId,
  });
}

/** 删除草稿：二次确认后软删本人草稿并刷新草稿页签 */
async function handleDeleteDraft(draft: FlowDraftItem): Promise<void> {
  if (deletingDraftKey.value !== null) return;
  try {
    await ElMessageBox.confirm(`确定删除草稿「${draft.recordTitle}」吗？删除后可在回收站中恢复。`, '删除草稿', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  const key = draftKey(draft);
  deletingDraftKey.value = key;
  try {
    await deleteDraft(draft.formId, draft.recordId);
    ElMessage.success('草稿已删除');
    if (draftsTab.list.length === 1 && draftsTab.page > 1) {
      draftsTab.page -= 1;
    }
    await loadTab('drafts');
  } catch (error) {
    ElMessage.error(error instanceof ApiError || error instanceof Error ? error.message : '删除失败，请稍后重试');
  } finally {
    deletingDraftKey.value = null;
  }
}

function statusTagType(status: string): 'warning' | 'success' | 'danger' | 'info' {
  if (status === 'approved') return 'success';
  if (status === 'running') return 'warning';
  if (status === 'rejected') return 'danger';
  return 'info';
}

function recordTitleOf(formName: string, recordTitle: string): string {
  return `${formName} / ${recordTitle}`;
}

/** 窗口内子标签（草稿编辑等）保存/提交完成：刷新工作台各页签 */
const windowMenuId = computed(() => props.windowMenuId ?? props.menu.id);
let unsubscribeTabSaved: (() => void) | null = null;

onMounted(() => {
  void loadAll();
  unsubscribeTabSaved = desktopStore.onTabSaved(windowMenuId.value, () => {
    void loadAll();
  });
});

onBeforeUnmount(() => {
  unsubscribeTabSaved?.();
  if (keywordTimer) {
    clearTimeout(keywordTimer);
    keywordTimer = null;
  }
});
</script>

<template>
  <div class="flow-center-view" data-testid="flow-center-view">
    <div class="center-toolbar">
      <el-input
        v-model="keyword"
        class="center-search"
        size="small"
        placeholder="搜索当前页签：标题 / 流程名称 / 节点名称"
        clearable
        data-testid="flow-center-search"
        @keyup.enter="runSearch"
        @clear="runSearch"
      />
      <el-button size="small" data-testid="flow-center-search-btn" @click="runSearch">搜索</el-button>
      <el-button size="small" data-testid="flow-center-reset-btn" @click="handleReset">重置</el-button>
    </div>

    <el-tabs v-model="activeTab" class="center-tabs" data-testid="flow-center-tabs" @tab-change="handleTabChange">
      <el-tab-pane name="todo">
        <template #label>
          <span data-testid="flow-tab-todo">我的待办（{{ todoTab.total }}）</span>
        </template>
        <el-table
          ref="todoTableRef"
          v-loading="loading"
          :data="todoTab.list"
          row-key="taskId"
          size="small"
          border
          empty-text="暂无待办任务"
          data-testid="flow-todo-table"
          :default-sort="todoDefaultSort"
          @sort-change="handleTabSortChange('todo', $event)"
          @header-dragend="tablePrefs.todo.handleHeaderDragend"
        >
          <el-table-column
            prop="flowName"
            column-key="flowName"
            label="流程名称"
            sortable="custom"
            :sort-orders="todoSort.sortOrdersFor('flowName')"
            :width="tablePrefs.todo.columnWidth('flowName')"
            :min-width="tablePrefs.todo.columnWidth('flowName') ? undefined : 120"
            show-overflow-tooltip
          />
          <el-table-column
            prop="recordTitle"
            column-key="recordTitle"
            label="业务记录"
            sortable="custom"
            :sort-orders="todoSort.sortOrdersFor('recordTitle')"
            :width="tablePrefs.todo.columnWidth('recordTitle')"
            :min-width="tablePrefs.todo.columnWidth('recordTitle') ? undefined : 150"
            show-overflow-tooltip
          >
            <template #default="{ row }">{{ recordTitleOf(row.formName, row.recordTitle) }}</template>
          </el-table-column>
          <el-table-column
            prop="nodeName"
            column-key="nodeName"
            label="当前节点"
            sortable="custom"
            :sort-orders="todoSort.sortOrdersFor('nodeName')"
            :width="tablePrefs.todo.columnWidth('nodeName') ?? 110"
            show-overflow-tooltip
          />
          <el-table-column
            prop="initiatorName"
            column-key="initiatorName"
            label="发起人"
            sortable="custom"
            :sort-orders="todoSort.sortOrdersFor('initiatorName')"
            :width="tablePrefs.todo.columnWidth('initiatorName') ?? 90"
            show-overflow-tooltip
          />
          <el-table-column
            prop="startedAt"
            column-key="startedAt"
            label="发起时间"
            sortable="custom"
            :sort-orders="todoSort.sortOrdersFor('startedAt')"
            :width="tablePrefs.todo.columnWidth('startedAt') ?? 150"
            show-overflow-tooltip
          />
          <el-table-column label="操作" width="110" align="center" fixed="right">
            <template #default="{ row }">
              <el-button
                size="small"
                link
                type="primary"
                data-testid="flow-todo-handle-btn"
                @click="openReadOnlyDetail(row)"
              >
                处理
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <ListPagination
          v-if="todoTab.total > 0"
          class="tab-pagination"
          :page="todoTab.page"
          :page-size="todoTab.pageSize"
          :total="todoTab.total"
          testid="flow-todo"
          @page-change="(page: number) => handlePageChange('todo', page)"
          @size-change="(size: number) => handlePageSizeChange('todo', size)"
        />
      </el-tab-pane>

      <el-tab-pane name="done">
        <template #label>
          <span data-testid="flow-tab-done">我的已办（{{ doneTab.total }}）</span>
        </template>
        <el-table
          ref="doneTableRef"
          v-loading="loading"
          :data="doneTab.list"
          row-key="taskId"
          size="small"
          border
          empty-text="暂无已办任务"
          data-testid="flow-done-table"
          :default-sort="doneDefaultSort"
          @sort-change="handleTabSortChange('done', $event)"
          @header-dragend="tablePrefs.done.handleHeaderDragend"
        >
          <el-table-column
            prop="flowName"
            column-key="flowName"
            label="流程名称"
            sortable="custom"
            :sort-orders="doneSort.sortOrdersFor('flowName')"
            :width="tablePrefs.done.columnWidth('flowName')"
            :min-width="tablePrefs.done.columnWidth('flowName') ? undefined : 120"
            show-overflow-tooltip
          />
          <el-table-column
            prop="recordTitle"
            column-key="recordTitle"
            label="业务记录"
            sortable="custom"
            :sort-orders="doneSort.sortOrdersFor('recordTitle')"
            :width="tablePrefs.done.columnWidth('recordTitle')"
            :min-width="tablePrefs.done.columnWidth('recordTitle') ? undefined : 150"
            show-overflow-tooltip
          >
            <template #default="{ row }">{{ recordTitleOf(row.formName, row.recordTitle) }}</template>
          </el-table-column>
          <el-table-column
            prop="nodeName"
            column-key="nodeName"
            label="审批节点"
            sortable="custom"
            :sort-orders="doneSort.sortOrdersFor('nodeName')"
            :width="tablePrefs.done.columnWidth('nodeName') ?? 110"
            show-overflow-tooltip
          />
          <el-table-column
            prop="action"
            column-key="action"
            label="处理结果"
            sortable="custom"
            :sort-orders="doneSort.sortOrdersFor('action')"
            :width="tablePrefs.done.columnWidth('action') ?? 80"
            align="center"
          >
            <template #default="{ row }">{{ flowActionLabel(row.action) }}</template>
          </el-table-column>
          <el-table-column
            prop="comment"
            column-key="comment"
            label="审批备注"
            sortable="custom"
            :sort-orders="doneSort.sortOrdersFor('comment')"
            :width="tablePrefs.done.columnWidth('comment')"
            :min-width="tablePrefs.done.columnWidth('comment') ? undefined : 130"
            show-overflow-tooltip
          >
            <template #default="{ row }">{{ row.comment || '—' }}</template>
          </el-table-column>
          <el-table-column
            prop="completedAt"
            column-key="completedAt"
            label="处理时间"
            sortable="custom"
            :sort-orders="doneSort.sortOrdersFor('completedAt')"
            :width="tablePrefs.done.columnWidth('completedAt') ?? 150"
            show-overflow-tooltip
          />
          <el-table-column label="操作" width="100" align="center" fixed="right">
            <template #default="{ row }">
              <el-button
                size="small"
                link
                type="primary"
                data-testid="flow-done-view-btn"
                @click="openReadOnlyDetail(row)"
              >
                查看详情
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <ListPagination
          v-if="doneTab.total > 0"
          class="tab-pagination"
          :page="doneTab.page"
          :page-size="doneTab.pageSize"
          :total="doneTab.total"
          testid="flow-done"
          @page-change="(page: number) => handlePageChange('done', page)"
          @size-change="(size: number) => handlePageSizeChange('done', size)"
        />
      </el-tab-pane>

      <el-tab-pane name="started">
        <template #label>
          <span data-testid="flow-tab-started">我发起的（{{ startedTab.total }}）</span>
        </template>
        <el-table
          ref="startedTableRef"
          v-loading="loading"
          :data="startedTab.list"
          row-key="id"
          size="small"
          border
          empty-text="暂无发起的流程"
          data-testid="flow-started-table"
          :default-sort="startedDefaultSort"
          @sort-change="handleTabSortChange('started', $event)"
          @header-dragend="tablePrefs.started.handleHeaderDragend"
        >
          <el-table-column
            prop="flowName"
            column-key="flowName"
            label="流程名称"
            sortable="custom"
            :sort-orders="startedSort.sortOrdersFor('flowName')"
            :width="tablePrefs.started.columnWidth('flowName')"
            :min-width="tablePrefs.started.columnWidth('flowName') ? undefined : 120"
            show-overflow-tooltip
          />
          <el-table-column
            prop="recordTitle"
            column-key="recordTitle"
            label="业务记录"
            sortable="custom"
            :sort-orders="startedSort.sortOrdersFor('recordTitle')"
            :width="tablePrefs.started.columnWidth('recordTitle')"
            :min-width="tablePrefs.started.columnWidth('recordTitle') ? undefined : 150"
            show-overflow-tooltip
          >
            <template #default="{ row }">{{ recordTitleOf(row.formName, row.recordTitle) }}</template>
          </el-table-column>
          <el-table-column
            prop="status"
            column-key="status"
            label="状态"
            sortable="custom"
            :sort-orders="startedSort.sortOrdersFor('status')"
            :width="tablePrefs.started.columnWidth('status') ?? 90"
            align="center"
          >
            <template #default="{ row }">
              <el-tag size="small" :type="statusTagType(row.status)" data-testid="flow-started-status">
                {{ flowStatusLabel(row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column
            prop="currentNodeName"
            column-key="currentNodeName"
            label="当前节点"
            sortable="custom"
            :sort-orders="startedSort.sortOrdersFor('currentNodeName')"
            :width="tablePrefs.started.columnWidth('currentNodeName') ?? 110"
            show-overflow-tooltip
          >
            <template #default="{ row }">{{ row.currentNodeName || '—' }}</template>
          </el-table-column>
          <el-table-column
            prop="startedAt"
            column-key="startedAt"
            label="发起时间"
            sortable="custom"
            :sort-orders="startedSort.sortOrdersFor('startedAt')"
            :width="tablePrefs.started.columnWidth('startedAt') ?? 150"
            show-overflow-tooltip
          />
          <el-table-column
            prop="finishedAt"
            column-key="finishedAt"
            label="完成时间"
            sortable="custom"
            :sort-orders="startedSort.sortOrdersFor('finishedAt')"
            :width="tablePrefs.started.columnWidth('finishedAt') ?? 150"
            show-overflow-tooltip
          >
            <template #default="{ row }">{{ row.finishedAt || '—' }}</template>
          </el-table-column>
          <el-table-column label="操作" width="210" align="center" fixed="right">
            <template #default="{ row }">
              <el-button
                size="small"
                link
                type="primary"
                data-testid="flow-started-view-btn"
                @click="openReadOnlyDetail(row)"
              >
                查看详情
              </el-button>
              <el-button
                v-if="row.capabilities.withdrawInstance"
                size="small"
                link
                type="danger"
                :loading="withdrawingId === row.id"
                data-testid="flow-started-withdraw-btn"
                @click="handleWithdraw(row)"
              >
                撤回
              </el-button>
              <el-button
                v-if="row.status === 'rejected' || row.status === 'withdrawn'"
                size="small"
                link
                type="warning"
                data-testid="flow-started-resubmit-btn"
                @click="handleResubmit(row)"
              >
                重新提交
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <ListPagination
          v-if="startedTab.total > 0"
          class="tab-pagination"
          :page="startedTab.page"
          :page-size="startedTab.pageSize"
          :total="startedTab.total"
          testid="flow-started"
          @page-change="(page: number) => handlePageChange('started', page)"
          @size-change="(size: number) => handlePageSizeChange('started', size)"
        />
      </el-tab-pane>

      <el-tab-pane name="cc">
        <template #label>
          <span data-testid="flow-tab-cc">抄送我的（{{ ccTab.total }}）</span>
        </template>
        <el-table
          ref="ccTableRef"
          v-loading="loading"
          :data="ccTab.list"
          row-key="id"
          size="small"
          border
          empty-text="暂无抄送记录"
          data-testid="flow-cc-table"
          :default-sort="ccDefaultSort"
          @sort-change="handleTabSortChange('cc', $event)"
          @header-dragend="tablePrefs.cc.handleHeaderDragend"
        >
          <el-table-column
            prop="flowName"
            column-key="flowName"
            label="流程名称"
            sortable="custom"
            :sort-orders="ccSort.sortOrdersFor('flowName')"
            :width="tablePrefs.cc.columnWidth('flowName')"
            :min-width="tablePrefs.cc.columnWidth('flowName') ? undefined : 120"
            show-overflow-tooltip
          />
          <el-table-column
            prop="recordTitle"
            column-key="recordTitle"
            label="业务记录"
            sortable="custom"
            :sort-orders="ccSort.sortOrdersFor('recordTitle')"
            :width="tablePrefs.cc.columnWidth('recordTitle')"
            :min-width="tablePrefs.cc.columnWidth('recordTitle') ? undefined : 150"
            show-overflow-tooltip
          >
            <template #default="{ row }">{{ recordTitleOf(row.formName, row.recordTitle) }}</template>
          </el-table-column>
          <el-table-column
            prop="nodeName"
            column-key="nodeName"
            label="抄送节点"
            sortable="custom"
            :sort-orders="ccSort.sortOrdersFor('nodeName')"
            :width="tablePrefs.cc.columnWidth('nodeName') ?? 110"
            show-overflow-tooltip
          />
          <el-table-column
            prop="initiatorName"
            column-key="initiatorName"
            label="发起人"
            sortable="custom"
            :sort-orders="ccSort.sortOrdersFor('initiatorName')"
            :width="tablePrefs.cc.columnWidth('initiatorName') ?? 90"
            show-overflow-tooltip
          />
          <el-table-column
            prop="createdAt"
            column-key="createdAt"
            label="抄送时间"
            sortable="custom"
            :sort-orders="ccSort.sortOrdersFor('createdAt')"
            :width="tablePrefs.cc.columnWidth('createdAt') ?? 150"
            show-overflow-tooltip
          />
          <el-table-column label="操作" width="100" align="center" fixed="right">
            <template #default="{ row }">
              <el-button
                size="small"
                link
                type="primary"
                data-testid="flow-cc-view-btn"
                @click="openReadOnlyDetail(row)"
              >
                查看详情
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <ListPagination
          v-if="ccTab.total > 0"
          class="tab-pagination"
          :page="ccTab.page"
          :page-size="ccTab.pageSize"
          :total="ccTab.total"
          testid="flow-cc"
          @page-change="(page: number) => handlePageChange('cc', page)"
          @size-change="(size: number) => handlePageSizeChange('cc', size)"
        />
      </el-tab-pane>

      <el-tab-pane name="drafts">
        <template #label>
          <span data-testid="flow-tab-drafts">草稿（{{ draftsTab.total }}）</span>
        </template>
        <el-table
          ref="draftsTableRef"
          v-loading="loading"
          :data="draftsTab.list"
          :row-key="draftKey"
          size="small"
          border
          empty-text="暂无草稿"
          data-testid="flow-drafts-table"
          :default-sort="draftsDefaultSort"
          @sort-change="handleTabSortChange('drafts', $event)"
          @header-dragend="tablePrefs.drafts.handleHeaderDragend"
        >
          <el-table-column
            prop="recordTitle"
            column-key="recordTitle"
            label="标题"
            sortable="custom"
            :sort-orders="draftsSort.sortOrdersFor('recordTitle')"
            :width="tablePrefs.drafts.columnWidth('recordTitle')"
            :min-width="tablePrefs.drafts.columnWidth('recordTitle') ? undefined : 160"
            show-overflow-tooltip
          />
          <el-table-column
            prop="formName"
            column-key="formName"
            label="表单名"
            sortable="custom"
            :sort-orders="draftsSort.sortOrdersFor('formName')"
            :width="tablePrefs.drafts.columnWidth('formName')"
            :min-width="tablePrefs.drafts.columnWidth('formName') ? undefined : 130"
            show-overflow-tooltip
          />
          <el-table-column
            prop="createdAt"
            column-key="createdAt"
            label="创建时间"
            sortable="custom"
            :sort-orders="draftsSort.sortOrdersFor('createdAt')"
            :width="tablePrefs.drafts.columnWidth('createdAt') ?? 150"
            show-overflow-tooltip
          />
          <el-table-column
            prop="updatedAt"
            column-key="updatedAt"
            label="更新时间"
            sortable="custom"
            :sort-orders="draftsSort.sortOrdersFor('updatedAt')"
            :width="tablePrefs.drafts.columnWidth('updatedAt') ?? 150"
            show-overflow-tooltip
          />
          <el-table-column label="操作" width="150" align="center" fixed="right">
            <template #default="{ row }">
              <el-button size="small" link type="primary" data-testid="flow-draft-edit-btn" @click="openDraft(row)">
                打开编辑
              </el-button>
              <el-button
                size="small"
                link
                type="danger"
                :loading="deletingDraftKey === draftKey(row)"
                data-testid="flow-draft-delete-btn"
                @click="handleDeleteDraft(row)"
              >
                删除
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <ListPagination
          v-if="draftsTab.total > 0"
          class="tab-pagination"
          :page="draftsTab.page"
          :page-size="draftsTab.pageSize"
          :total="draftsTab.total"
          testid="flow-drafts"
          @page-change="(page: number) => handlePageChange('drafts', page)"
          @size-change="(size: number) => handlePageSizeChange('drafts', size)"
        />
      </el-tab-pane>
    </el-tabs>

    <div v-if="loadError" class="center-error" data-testid="flow-center-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="loadAll">重新加载</el-button>
    </div>
  </div>
</template>

<style scoped>
.flow-center-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 10px 16px 18px;
  box-sizing: border-box;
  overflow: auto;
  user-select: text;
}

.center-toolbar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-bottom: 6px;
}

.center-search {
  width: 300px;
  max-width: 100%;
}

.center-tabs {
  flex: 1;
  min-height: 0;
}

.tab-pagination {
  margin-top: 10px;
}
</style>

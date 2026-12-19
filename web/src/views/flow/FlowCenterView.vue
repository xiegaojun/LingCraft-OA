<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  deleteDraft,
  fetchCcRecords,
  fetchDoneTasks,
  fetchDrafts,
  fetchStartedInstances,
  fetchTodoTasks,
  withdrawInstance,
} from '@/api/flows';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import FlowDetailDrawer from '@/components/flow/FlowDetailDrawer.vue';
import { useDesktopStore } from '@/stores/desktop';
import type { FlowCcItem, FlowDoneItem, FlowDraftItem, FlowInstanceItem, FlowTodoItem, MenuItem } from '@/types/api';
import { flowActionLabel, flowStatusLabel } from './flow-format';

/**
 * 工作台（内置菜单 flow-center 窗口，名称「工作台」）：我的待办 / 我的已办 / 我发起的 / 抄送我的 / 草稿 五个页签。
 * - 顶部搜索框作用于当前页签列表（后端 keyword：记录标题 / 流程名称 / 节点名称；草稿按标题 / 表单名），
 *   切换页签保留搜索词并按当前搜索词重新查询；
 * - 流程详情抽屉展示业务数据（只读）、审批进度、任务处理状态与审批历史；
 * - 待办任务可填写审批意见后同意、驳回（可选退回线指向的更早节点或开始节点）或转交其他启用用户；
 * - 发起人可在「我发起的」中撤回审批中的实例，被驳回/已撤回的实例可「重新提交」（打开表单窗口编辑记录后重新提交审批）；
 * - 「抄送我的」列出抄送给当前用户的抄送记录，可只读打开流程详情（不显示审批处理面板）；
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

const activeTab = ref<CenterTab>('todo');
const loading = ref(false);
const loadError = ref('');
const todoList = ref<FlowTodoItem[]>([]);
const doneList = ref<FlowDoneItem[]>([]);
const startedList = ref<FlowInstanceItem[]>([]);
const ccList = ref<FlowCcItem[]>([]);
const drafts = ref<FlowDraftItem[]>([]);
const draftTotal = ref(0);
const draftPage = ref(1);
const draftPageSize = ref(10);

/** 顶部搜索词：作用于当前页签列表，切换页签保留并重新查询 */
const keyword = ref('');
let keywordTimer: ReturnType<typeof setTimeout> | null = null;
/** 加载序号：仅最后一次查询的结果生效，避免慢响应覆盖新结果 */
let loadSeq = 0;

const detailVisible = ref(false);
const detailInstanceId = ref<number | null>(null);
/** 从「我的待办」打开详情时的当前任务 id（仅该任务可处理） */
const detailTaskId = ref<number | null>(null);
const pendingTaskIds = computed(() => todoList.value.map((item) => item.taskId));
/** 正在撤回的实例 id（防重复点击） */
const withdrawingId = ref<number | null>(null);
/** 正在删除的草稿键（formId:recordId，防重复点击） */
const deletingDraftKey = ref<string | null>(null);

function keywordText(): string {
  return keyword.value.trim();
}

function draftKey(row: { formId: number; recordId: number }): string {
  return `${row.formId}:${row.recordId}`;
}

function centerErrorText(error: unknown): string {
  return error instanceof ApiError || error instanceof Error ? error.message : '工作台数据加载失败，请稍后重试';
}

/** 刷新全部页签（初始加载、审批处理/撤回/子标签保存后）：各页签均按当前搜索词查询 */
async function loadAll(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  loadError.value = '';
  const kw = keywordText();
  try {
    const [todo, done, started, cc, draftResult] = await Promise.all([
      fetchTodoTasks({ keyword: kw }),
      fetchDoneTasks({ keyword: kw }),
      fetchStartedInstances({ keyword: kw }),
      fetchCcRecords({ keyword: kw }),
      fetchDrafts({ keyword: kw, page: draftPage.value, pageSize: draftPageSize.value }),
    ]);
    if (seq !== loadSeq) return;
    todoList.value = todo;
    doneList.value = done;
    startedList.value = started;
    ccList.value = cc;
    drafts.value = draftResult.list;
    draftTotal.value = draftResult.total;
  } catch (error) {
    if (seq !== loadSeq) return;
    loadError.value = centerErrorText(error);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

/** 仅按当前搜索词重新查询指定页签（搜索与切换页签时使用） */
async function loadTab(tab: CenterTab): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  loadError.value = '';
  const kw = keywordText();
  try {
    if (tab === 'drafts') {
      let result = await fetchDrafts({ keyword: kw, page: draftPage.value, pageSize: draftPageSize.value });
      // 当前页因删除/过滤而越界时回到最后一页
      if (result.list.length === 0 && result.total > 0 && draftPage.value > 1) {
        draftPage.value = Math.max(1, Math.ceil(result.total / draftPageSize.value));
        result = await fetchDrafts({ keyword: kw, page: draftPage.value, pageSize: draftPageSize.value });
      }
      if (seq !== loadSeq) return;
      drafts.value = result.list;
      draftTotal.value = result.total;
      return;
    }
    if (tab === 'todo') {
      const list = await fetchTodoTasks({ keyword: kw });
      if (seq === loadSeq) todoList.value = list;
    } else if (tab === 'done') {
      const list = await fetchDoneTasks({ keyword: kw });
      if (seq === loadSeq) doneList.value = list;
    } else if (tab === 'started') {
      const list = await fetchStartedInstances({ keyword: kw });
      if (seq === loadSeq) startedList.value = list;
    } else {
      const list = await fetchCcRecords({ keyword: kw });
      if (seq === loadSeq) ccList.value = list;
    }
  } catch (error) {
    if (seq !== loadSeq) return;
    loadError.value = centerErrorText(error);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

/** 立即按当前搜索词查询当前页签（回车 / 清空 / 防抖到期）：草稿页签回到第一页 */
function runSearch(): void {
  if (keywordTimer) {
    clearTimeout(keywordTimer);
    keywordTimer = null;
  }
  draftPage.value = 1;
  void loadTab(activeTab.value);
}

watch(keyword, () => {
  if (keywordTimer) clearTimeout(keywordTimer);
  keywordTimer = setTimeout(() => {
    keywordTimer = null;
    draftPage.value = 1;
    void loadTab(activeTab.value);
  }, 300);
});

/** 切换页签：保留搜索词并按当前搜索词查询目标页签 */
function handleTabChange(name: string | number): void {
  void loadTab(name as CenterTab);
}

function handleDraftPageChange(page: number): void {
  draftPage.value = page;
  void loadTab('drafts');
}

function handleDraftSizeChange(size: number): void {
  draftPageSize.value = size;
  draftPage.value = 1;
  void loadTab('drafts');
}

function openDetail(instanceId: number, taskId: number | null = null): void {
  detailInstanceId.value = instanceId;
  detailTaskId.value = taskId;
  detailVisible.value = true;
}

/** 详情抽屉内审批处理成功：刷新工作台各页签数据 */
function onDetailProcessed(): void {
  void loadAll();
}

/** 撤回：发起人撤回审批中的实例 */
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
  const formMenu = desktopStore.menus.find(
    (menu) => menu.contentType === 'form' && Number(menu.target) === instance.formId,
  );
  if (formMenu) {
    desktopStore.openMenu(formMenu.id, { recordId: instance.recordId });
    return;
  }
  desktopStore.openFormTab(props.menu.id, instance.formId, instance.formName, { recordId: instance.recordId });
}

/**
 * 打开草稿继续编辑：在本窗口内打开表单子标签（携带 recordId 回填草稿）；
 * 若当前用户有该表单的表单菜单，同时携带写记录入口与提交审批菜单 id（X-Menu-Id / submit 按钮权限校验）。
 */
function openDraft(draft: FlowDraftItem): void {
  const formMenu = desktopStore.menus.find(
    (menu) => menu.contentType === 'form' && Number(menu.target) === draft.formId,
  );
  const formMenuId = formMenu ? formMenu.id : null;
  desktopStore.openFormTab(props.menu.id, draft.formId, draft.formName, {
    recordId: draft.recordId,
    permissionMenuId: formMenuId,
    submitMenuId: formMenuId,
  });
}

/** 删除草稿：二次确认后软删本人草稿并刷新草稿页签 */
async function handleDeleteDraft(draft: FlowDraftItem): Promise<void> {
  if (deletingDraftKey.value !== null) return;
  try {
    await ElMessageBox.confirm(`确定删除草稿「${draft.recordTitle}」吗？删除后不可恢复。`, '删除草稿', {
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
    if (drafts.value.length === 1 && draftPage.value > 1) {
      draftPage.value -= 1;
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
    </div>

    <el-tabs v-model="activeTab" class="center-tabs" data-testid="flow-center-tabs" @tab-change="handleTabChange">
      <el-tab-pane name="todo">
        <template #label>
          <span data-testid="flow-tab-todo">我的待办（{{ todoList.length }}）</span>
        </template>
        <el-table
          v-loading="loading"
          :data="todoList"
          row-key="taskId"
          size="small"
          border
          empty-text="暂无待办任务"
          data-testid="flow-todo-table"
        >
          <el-table-column prop="flowName" label="流程名称" min-width="120" show-overflow-tooltip />
          <el-table-column label="业务记录" min-width="150" show-overflow-tooltip>
            <template #default="{ row }">{{ recordTitleOf(row.formName, row.recordTitle) }}</template>
          </el-table-column>
          <el-table-column prop="nodeName" label="当前节点" width="110" show-overflow-tooltip />
          <el-table-column prop="initiatorName" label="发起人" width="90" show-overflow-tooltip />
          <el-table-column prop="startedAt" label="发起时间" width="150" show-overflow-tooltip />
          <el-table-column label="操作" width="110" align="center" fixed="right">
            <template #default="{ row }">
              <el-button
                size="small"
                link
                type="primary"
                data-testid="flow-todo-handle-btn"
                @click="openDetail(row.instanceId, row.taskId)"
              >
                处理
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane name="done">
        <template #label>
          <span data-testid="flow-tab-done">我的已办（{{ doneList.length }}）</span>
        </template>
        <el-table
          v-loading="loading"
          :data="doneList"
          row-key="taskId"
          size="small"
          border
          empty-text="暂无已办任务"
          data-testid="flow-done-table"
        >
          <el-table-column prop="flowName" label="流程名称" min-width="120" show-overflow-tooltip />
          <el-table-column label="业务记录" min-width="150" show-overflow-tooltip>
            <template #default="{ row }">{{ recordTitleOf(row.formName, row.recordTitle) }}</template>
          </el-table-column>
          <el-table-column prop="nodeName" label="审批节点" width="110" show-overflow-tooltip />
          <el-table-column label="处理结果" width="80" align="center">
            <template #default="{ row }">{{ flowActionLabel(row.action) }}</template>
          </el-table-column>
          <el-table-column label="审批意见" min-width="130" show-overflow-tooltip>
            <template #default="{ row }">{{ row.comment || '—' }}</template>
          </el-table-column>
          <el-table-column prop="completedAt" label="处理时间" width="150" show-overflow-tooltip />
          <el-table-column label="操作" width="100" align="center" fixed="right">
            <template #default="{ row }">
              <el-button
                size="small"
                link
                type="primary"
                data-testid="flow-done-view-btn"
                @click="openDetail(row.instanceId)"
              >
                查看详情
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane name="started">
        <template #label>
          <span data-testid="flow-tab-started">我发起的（{{ startedList.length }}）</span>
        </template>
        <el-table
          v-loading="loading"
          :data="startedList"
          row-key="id"
          size="small"
          border
          empty-text="暂无发起的流程"
          data-testid="flow-started-table"
        >
          <el-table-column prop="flowName" label="流程名称" min-width="120" show-overflow-tooltip />
          <el-table-column label="业务记录" min-width="150" show-overflow-tooltip>
            <template #default="{ row }">{{ recordTitleOf(row.formName, row.recordTitle) }}</template>
          </el-table-column>
          <el-table-column label="状态" width="90" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="statusTagType(row.status)" data-testid="flow-started-status">
                {{ flowStatusLabel(row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="当前节点" width="110" show-overflow-tooltip>
            <template #default="{ row }">{{ row.currentNodeName || '—' }}</template>
          </el-table-column>
          <el-table-column prop="startedAt" label="发起时间" width="150" show-overflow-tooltip />
          <el-table-column label="完成时间" width="150" show-overflow-tooltip>
            <template #default="{ row }">{{ row.finishedAt || '—' }}</template>
          </el-table-column>
          <el-table-column label="操作" width="210" align="center" fixed="right">
            <template #default="{ row }">
              <el-button
                size="small"
                link
                type="primary"
                data-testid="flow-started-view-btn"
                @click="openDetail(row.id)"
              >
                查看详情
              </el-button>
              <el-button
                v-if="row.status === 'running'"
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
      </el-tab-pane>

      <el-tab-pane name="cc">
        <template #label>
          <span data-testid="flow-tab-cc">抄送我的（{{ ccList.length }}）</span>
        </template>
        <el-table
          v-loading="loading"
          :data="ccList"
          row-key="id"
          size="small"
          border
          empty-text="暂无抄送记录"
          data-testid="flow-cc-table"
        >
          <el-table-column prop="flowName" label="流程名称" min-width="120" show-overflow-tooltip />
          <el-table-column label="业务记录" min-width="150" show-overflow-tooltip>
            <template #default="{ row }">{{ recordTitleOf(row.formName, row.recordTitle) }}</template>
          </el-table-column>
          <el-table-column prop="nodeName" label="抄送节点" width="110" show-overflow-tooltip />
          <el-table-column prop="initiatorName" label="发起人" width="90" show-overflow-tooltip />
          <el-table-column prop="createdAt" label="抄送时间" width="150" show-overflow-tooltip />
          <el-table-column label="操作" width="100" align="center" fixed="right">
            <template #default="{ row }">
              <el-button
                size="small"
                link
                type="primary"
                data-testid="flow-cc-view-btn"
                @click="openDetail(row.instanceId)"
              >
                查看详情
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane name="drafts">
        <template #label>
          <span data-testid="flow-tab-drafts">草稿（{{ draftTotal }}）</span>
        </template>
        <el-table
          v-loading="loading"
          :data="drafts"
          :row-key="draftKey"
          size="small"
          border
          empty-text="暂无草稿"
          data-testid="flow-drafts-table"
        >
          <el-table-column prop="recordTitle" label="标题" min-width="160" show-overflow-tooltip />
          <el-table-column prop="formName" label="表单名" min-width="130" show-overflow-tooltip />
          <el-table-column prop="createdAt" label="创建时间" width="150" show-overflow-tooltip />
          <el-table-column prop="updatedAt" label="更新时间" width="150" show-overflow-tooltip />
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
          v-if="draftTotal > 0"
          class="drafts-pagination"
          :page="draftPage"
          :page-size="draftPageSize"
          :total="draftTotal"
          testid="flow-drafts"
          @page-change="handleDraftPageChange"
          @size-change="handleDraftSizeChange"
        />
      </el-tab-pane>
    </el-tabs>

    <div v-if="loadError" class="center-error" data-testid="flow-center-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="loadAll">重新加载</el-button>
    </div>

    <FlowDetailDrawer
      v-model="detailVisible"
      :instance-id="detailInstanceId"
      :task-id="detailTaskId"
      :pending-task-ids="pendingTaskIds"
      @processed="onDetailProcessed"
    />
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
  justify-content: flex-end;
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

.drafts-pagination {
  margin-top: 10px;
}
</style>

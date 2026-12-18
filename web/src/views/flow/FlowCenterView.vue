<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { fetchCcRecords, fetchDoneTasks, fetchStartedInstances, fetchTodoTasks, withdrawInstance } from '@/api/flows';
import { ApiError } from '@/api/http';
import FlowDetailDrawer from '@/components/flow/FlowDetailDrawer.vue';
import { useDesktopStore } from '@/stores/desktop';
import type { FlowCcItem, FlowDoneItem, FlowInstanceItem, FlowTodoItem, MenuItem } from '@/types/api';
import { flowActionLabel, flowStatusLabel } from './flow-format';

/**
 * 流程中心（内置菜单 flow-center 窗口）：我的待办 / 我的已办 / 我发起的 / 抄送我的 四个页签。
 * 流程详情抽屉展示业务数据（只读）、审批进度、任务处理状态与审批历史；
 * 待办任务可填写审批意见后同意、驳回（可选退回线指向的更早节点或开始节点）或转交其他启用用户；
 * 发起人可在「我发起的」中撤回审批中的实例，被驳回/已撤回的实例可「重新提交」（打开表单窗口编辑记录后重新提交审批）；
 * 「抄送我的」列出抄送给当前用户的抄送记录，可只读打开流程详情（不显示审批处理面板）。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const desktopStore = useDesktopStore();

type CenterTab = 'todo' | 'done' | 'started' | 'cc';

const activeTab = ref<CenterTab>('todo');
const loading = ref(false);
const loadError = ref('');
const todoList = ref<FlowTodoItem[]>([]);
const doneList = ref<FlowDoneItem[]>([]);
const startedList = ref<FlowInstanceItem[]>([]);
const ccList = ref<FlowCcItem[]>([]);

const detailVisible = ref(false);
const detailInstanceId = ref<number | null>(null);
/** 从「我的待办」打开详情时的当前任务 id（仅该任务可处理） */
const detailTaskId = ref<number | null>(null);
const pendingTaskIds = computed(() => todoList.value.map((item) => item.taskId));
/** 正在撤回的实例 id（防重复点击） */
const withdrawingId = ref<number | null>(null);

async function loadAll(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const [todo, done, started, cc] = await Promise.all([
      fetchTodoTasks(),
      fetchDoneTasks(),
      fetchStartedInstances(),
      fetchCcRecords(),
    ]);
    todoList.value = todo;
    doneList.value = done;
    startedList.value = started;
    ccList.value = cc;
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '流程中心数据加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadAll();
});

function openDetail(instanceId: number, taskId: number | null = null): void {
  detailInstanceId.value = instanceId;
  detailTaskId.value = taskId;
  detailVisible.value = true;
}

/** 详情抽屉内审批处理成功：刷新流程中心各页签数据 */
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

function statusTagType(status: string): 'warning' | 'success' | 'danger' | 'info' {
  if (status === 'approved') return 'success';
  if (status === 'running') return 'warning';
  if (status === 'rejected') return 'danger';
  return 'info';
}

function recordTitleOf(formName: string, recordTitle: string): string {
  return `${formName} / ${recordTitle}`;
}
</script>

<template>
  <div class="flow-center-view" data-testid="flow-center-view">
    <el-tabs v-model="activeTab" class="center-tabs" data-testid="flow-center-tabs">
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
        <el-table :data="ccList" row-key="id" size="small" border empty-text="暂无抄送记录" data-testid="flow-cc-table">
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

.center-tabs {
  flex: 1;
  min-height: 0;
}
</style>

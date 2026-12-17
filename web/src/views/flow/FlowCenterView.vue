<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  approveTask,
  fetchCcRecords,
  fetchDoneTasks,
  fetchFlowDetail,
  fetchStartedInstances,
  fetchTodoTasks,
  rejectTask,
  transferTask,
  withdrawInstance,
} from '@/api/flows';
import { fetchFormUserOptions } from '@/api/forms';
import { ApiError } from '@/api/http';
import { useDesktopStore } from '@/stores/desktop';
import type {
  FlowCcItem,
  FlowDetail,
  FlowDoneItem,
  FlowInstanceItem,
  FlowTodoItem,
  FormUserOption,
} from '@/types/api';
import {
  flowActionLabel,
  flowHistoryActionText,
  flowMultiModeLabel,
  flowNodeTypeLabel,
  flowProgressStatusLabel,
  flowStatusLabel,
  flowTaskStatusLabel,
  formatFlowFieldValue,
} from './flow-format';

/**
 * 流程中心（内置菜单 flow-center 窗口）：我的待办 / 我的已办 / 我发起的 / 抄送我的 四个页签。
 * 流程详情抽屉展示业务数据（只读）、审批进度、任务处理状态与审批历史；
 * 待办任务可填写审批意见后同意、驳回（可选退回线指向的更早节点或开始节点）或转交其他启用用户；
 * 发起人可在「我发起的」中撤回审批中的实例，被驳回/已撤回的实例可「重新提交」（打开表单窗口编辑记录后重新提交审批）；
 * 「抄送我的」列出抄送给当前用户的抄送记录，可只读打开流程详情（不显示审批处理面板）。
 */
defineProps<{
  menu?: unknown;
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
const detailLoading = ref(false);
const detailError = ref('');
const detail = ref<FlowDetail | null>(null);
/** 从「我的待办」打开详情时的当前任务 id（仅该任务可处理） */
const activeTaskId = ref<number | null>(null);
const comment = ref('');
const approving = ref(false);
const rejecting = ref(false);
const transferring = ref(false);
/** 驳回目标下拉选中值（来自详情 rejectTargets，默认选中第一项即默认目标） */
const rejectTargetId = ref('');
/** 转交目标用户候选项（启用用户）与选中值 */
const transferUsers = ref<FormUserOption[]>([]);
const transferUserId = ref<number | null>(null);
/** 正在撤回的实例 id（防重复点击） */
const withdrawingId = ref<number | null>(null);

const historyRows = computed(() => detail.value?.history ?? []);
const progressRows = computed(() => detail.value?.progress ?? []);
/** 任务处理状态（多人审批：谁同意 / 谁驳回 / 谁转交 / 谁待办 / 谁被取消） */
const taskRows = computed(() => detail.value?.tasks ?? []);
const recordFields = computed(() => detail.value?.fields ?? []);
const recordData = computed<Record<string, unknown>>(() => (detail.value?.record ?? {}) as Record<string, unknown>);
/** 当前节点驳回可选目标（默认目标在前） */
const rejectTargets = computed(() => detail.value?.rejectTargets ?? []);
/** 当前待办任务仍可处理：来自我的待办、实例审批中、该节点仍在当前节点 */
const canApprove = computed(() => {
  if (activeTaskId.value === null || !detail.value) return false;
  const instance = detail.value.instance;
  if (instance.status !== 'running') return false;
  const todo = todoList.value.find((item) => item.taskId === activeTaskId.value);
  return Boolean(todo && todo.instanceId === instance.id);
});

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

async function openDetail(instanceId: number, taskId: number | null = null): Promise<void> {
  activeTaskId.value = taskId;
  comment.value = '';
  rejectTargetId.value = '';
  transferUserId.value = null;
  detailError.value = '';
  detailVisible.value = true;
  if (taskId !== null) {
    void ensureTransferUsers();
  }
  await loadDetail(instanceId);
}

/** 加载转交目标用户候选项（启用用户，仅首次打开待办详情时请求） */
async function ensureTransferUsers(): Promise<void> {
  if (transferUsers.value.length > 0) return;
  try {
    transferUsers.value = await fetchFormUserOptions();
  } catch {
    transferUsers.value = [];
  }
}

async function loadDetail(instanceId: number): Promise<void> {
  detailLoading.value = true;
  detailError.value = '';
  try {
    detail.value = await fetchFlowDetail(instanceId);
    // 驳回目标默认选中第一项（后端保证默认目标排在最前）
    const targets = detail.value.rejectTargets ?? [];
    rejectTargetId.value = targets[0]?.nodeId ?? '';
  } catch (error) {
    detailError.value = error instanceof ApiError ? error.message : '流程详情加载失败，请稍后重试';
  } finally {
    detailLoading.value = false;
  }
}

async function handleApprove(): Promise<void> {
  if (activeTaskId.value === null || approving.value) return;
  approving.value = true;
  detailError.value = '';
  try {
    await approveTask(activeTaskId.value, comment.value);
    ElMessage.success('审批已同意');
    activeTaskId.value = null;
    detailVisible.value = false;
    await loadAll();
  } catch (error) {
    detailError.value = error instanceof ApiError || error instanceof Error ? error.message : '审批处理失败，请稍后重试';
  } finally {
    approving.value = false;
  }
}

/** 驳回：未选目标时退回上一审批节点（后端默认）；有退回线时退回所选更早节点或开始节点 */
async function handleReject(): Promise<void> {
  if (activeTaskId.value === null || rejecting.value) return;
  rejecting.value = true;
  detailError.value = '';
  try {
    await rejectTask(activeTaskId.value, {
      comment: comment.value,
      targetNodeId: rejectTargetId.value || null,
    });
    ElMessage.success('审批已驳回');
    activeTaskId.value = null;
    detailVisible.value = false;
    await loadAll();
  } catch (error) {
    detailError.value = error instanceof ApiError || error instanceof Error ? error.message : '驳回失败，请稍后重试';
  } finally {
    rejecting.value = false;
  }
}

/** 转交：把当前待办交给所选启用用户 */
async function handleTransfer(): Promise<void> {
  if (activeTaskId.value === null || transferring.value) return;
  if (transferUserId.value === null) {
    detailError.value = '请选择转交目标用户';
    return;
  }
  transferring.value = true;
  detailError.value = '';
  try {
    await transferTask(activeTaskId.value, { targetUserId: transferUserId.value, comment: comment.value });
    ElMessage.success('审批已转交');
    activeTaskId.value = null;
    detailVisible.value = false;
    await loadAll();
  } catch (error) {
    detailError.value = error instanceof ApiError || error instanceof Error ? error.message : '转交失败，请稍后重试';
  } finally {
    transferring.value = false;
  }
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

/** 重新提交：打开表单菜单窗口（携带 recordId 进入编辑模式），发起人修改记录后可再次提交审批 */
function handleResubmit(instance: FlowInstanceItem): void {
  const formMenu = desktopStore.menus.find(
    (menu) => menu.contentType === 'form' && Number(menu.target) === instance.formId,
  );
  if (formMenu) {
    desktopStore.openMenu(formMenu.id, { recordId: instance.recordId });
    return;
  }
  desktopStore.openFormRuntime(instance.formId, instance.formName, { recordId: instance.recordId });
}

function statusTagType(status: string): 'warning' | 'success' | 'danger' | 'info' {
  if (status === 'approved') return 'success';
  if (status === 'running') return 'warning';
  if (status === 'rejected') return 'danger';
  return 'info';
}

function taskStatusTagType(status: string): 'warning' | 'success' | 'danger' | 'info' {
  if (status === 'approved') return 'success';
  if (status === 'pending') return 'warning';
  if (status === 'rejected') return 'danger';
  return 'info';
}

function progressMark(status: string): string {
  if (status === 'done') return '✓';
  if (status === 'current') return '●';
  return '○';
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
        <el-table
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
    </el-tabs>

    <div v-if="loadError" class="center-error" data-testid="flow-center-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="loadAll">重新加载</el-button>
    </div>

    <el-drawer
      v-model="detailVisible"
      title="流程详情"
      size="580px"
      :append-to-body="true"
      data-testid="flow-detail-drawer"
      @closed="detail = null"
    >
      <div v-loading="detailLoading" class="detail-body" data-testid="flow-detail">
        <el-alert
          v-if="detailError"
          :title="detailError"
          type="error"
          show-icon
          :closable="false"
          data-testid="flow-detail-error"
        />
        <template v-if="detail">
          <section class="detail-section">
            <h4 class="section-title">基本信息</h4>
            <dl class="info-grid">
              <dt>流程名称</dt>
              <dd data-testid="flow-detail-flow-name">{{ detail.instance.flowName }}</dd>
              <dt>状态</dt>
              <dd>
                <el-tag size="small" :type="statusTagType(detail.instance.status)" data-testid="flow-detail-status">
                  {{ flowStatusLabel(detail.instance.status) }}
                </el-tag>
              </dd>
              <dt>发起人</dt>
              <dd data-testid="flow-detail-initiator">{{ detail.instance.initiatorName || '—' }}</dd>
              <dt>发起时间</dt>
              <dd>{{ detail.instance.startedAt || '—' }}</dd>
              <dt>完成时间</dt>
              <dd>{{ detail.instance.finishedAt || '—' }}</dd>
              <dt>当前节点</dt>
              <dd>{{ detail.instance.currentNodeName || '—' }}</dd>
            </dl>
          </section>

          <section class="detail-section">
            <h4 class="section-title">审批进度</h4>
            <ol class="progress-list" data-testid="flow-detail-progress">
              <li
                v-for="item in progressRows"
                :key="item.nodeId"
                class="progress-item"
                :class="`progress-${item.status}`"
                :data-status="item.status"
                :data-node-type="item.nodeType"
                :data-node-name="item.nodeName"
                data-testid="flow-progress-item"
              >
                <span class="progress-mark">{{ progressMark(item.status) }}</span>
                <span class="progress-name">{{ item.nodeName }}</span>
                <span class="progress-meta">
                  {{ flowNodeTypeLabel(item.nodeType) }}<template v-if="item.multiMode"> · {{ flowMultiModeLabel(item.multiMode) }}</template> · {{ flowProgressStatusLabel(item.status) }}
                </span>
              </li>
            </ol>
          </section>

          <section v-if="taskRows.length > 0" class="detail-section">
            <h4 class="section-title">审批任务</h4>
            <el-table
              :data="taskRows"
              row-key="id"
              size="small"
              border
              empty-text="暂无审批任务"
              data-testid="flow-detail-tasks"
            >
              <el-table-column prop="nodeName" label="节点" width="92" show-overflow-tooltip />
              <el-table-column label="审批人" width="86" show-overflow-tooltip>
                <template #default="{ row }">{{ row.assigneeName || `#${row.assigneeId}` }}</template>
              </el-table-column>
              <el-table-column label="处理状态" width="84" align="center">
                <template #default="{ row }">
                  <el-tag
                    size="small"
                    :type="taskStatusTagType(row.status)"
                    :data-task-status="row.status"
                    data-testid="flow-task-status"
                  >
                    {{ flowTaskStatusLabel(row.status) }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="审批意见" min-width="96" show-overflow-tooltip>
                <template #default="{ row }">{{ row.comment || '—' }}</template>
              </el-table-column>
              <el-table-column label="处理时间" width="136" show-overflow-tooltip>
                <template #default="{ row }">{{ row.completedAt || '—' }}</template>
              </el-table-column>
            </el-table>
          </section>

          <section class="detail-section">
            <h4 class="section-title">业务数据（只读）</h4>
            <div v-if="!detail.record" class="detail-empty" data-testid="flow-record-missing">业务记录不存在或已删除</div>
            <dl v-else class="record-grid" data-testid="flow-detail-record">
              <template v-for="field in recordFields" :key="field.name">
                <dt>{{ field.label }}</dt>
                <dd :data-field="field.name" data-testid="flow-record-value">
                  {{ formatFlowFieldValue(field, recordData) }}
                </dd>
              </template>
            </dl>
          </section>

          <section class="detail-section">
            <h4 class="section-title">审批历史</h4>
            <el-table
              :data="historyRows"
              row-key="id"
              size="small"
              border
              empty-text="暂无审批记录"
              data-testid="flow-detail-history"
            >
              <el-table-column prop="nodeName" label="节点" width="86" show-overflow-tooltip />
              <el-table-column prop="operatorName" label="操作人" width="80" show-overflow-tooltip />
              <el-table-column label="动作" width="120" align="center">
                <template #default="{ row }">
                  <span data-testid="flow-history-action">{{ flowHistoryActionText(row) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="审批意见" min-width="100" show-overflow-tooltip>
                <template #default="{ row }">{{ row.comment || '—' }}</template>
              </el-table-column>
              <el-table-column prop="createdAt" label="时间" width="132" show-overflow-tooltip />
            </el-table>
          </section>

          <section v-if="canApprove" class="detail-section approve-section" data-testid="flow-approve-panel">
            <h4 class="section-title">审批处理</h4>
            <el-input
              v-model="comment"
              type="textarea"
              :rows="2"
              maxlength="500"
              placeholder="审批意见（可选）"
              data-testid="flow-approve-comment"
            />
            <div v-if="rejectTargets.length > 0" class="approve-row">
              <span class="approve-label">驳回至</span>
              <el-select
                v-model="rejectTargetId"
                size="small"
                class="approve-select"
                placeholder="选择驳回目标"
                data-testid="flow-reject-target-select"
              >
                <el-option
                  v-for="target in rejectTargets"
                  :key="target.nodeId"
                  :label="target.nodeName"
                  :value="target.nodeId"
                />
              </el-select>
            </div>
            <div class="approve-row">
              <span class="approve-label">转交给</span>
              <el-select
                v-model="transferUserId"
                size="small"
                class="approve-select"
                filterable
                placeholder="选择接收人"
                data-testid="flow-transfer-user-select"
              >
                <el-option v-for="user in transferUsers" :key="user.id" :label="user.name" :value="user.id" />
              </el-select>
            </div>
            <div class="approve-actions">
              <el-button
                type="primary"
                size="small"
                :loading="approving"
                data-testid="flow-approve-submit"
                @click="handleApprove"
              >
                同意
              </el-button>
              <el-button
                type="danger"
                plain
                size="small"
                :loading="rejecting"
                data-testid="flow-reject-submit"
                @click="handleReject"
              >
                驳回
              </el-button>
              <el-button
                plain
                size="small"
                :loading="transferring"
                data-testid="flow-transfer-submit"
                @click="handleTransfer"
              >
                转交
              </el-button>
            </div>
          </section>
        </template>
      </div>
    </el-drawer>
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

.detail-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-bottom: 12px;
}

.detail-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.info-grid,
.record-grid {
  display: grid;
  grid-template-columns: 84px 1fr;
  row-gap: 6px;
  column-gap: 10px;
  margin: 0;
  font-size: 13px;
}

.info-grid dt,
.record-grid dt {
  color: var(--lc-text-muted);
}

.info-grid dd,
.record-grid dd {
  margin: 0;
  color: var(--lc-text);
  word-break: break-word;
}

.progress-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.progress-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 12px;
  border: 1px solid var(--lc-border-strong);
  color: var(--lc-text-3);
  background: var(--lc-surface);
}

.progress-item.progress-done {
  border-color: var(--lc-success-border);
  color: var(--lc-success-text);
  background: var(--lc-success-soft);
}

.progress-item.progress-current {
  border-color: var(--lc-signal);
  color: var(--lc-signal);
  background: var(--lc-signal-soft);
  font-weight: 600;
}

.progress-mark {
  font-size: 11px;
}

.progress-meta {
  color: var(--lc-text-muted);
  font-weight: 400;
}

.detail-empty {
  font-size: 13px;
  color: var(--lc-text-muted);
}

.approve-section {
  padding: 10px 12px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.approve-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.approve-label {
  flex-shrink: 0;
  width: 48px;
  font-size: 12px;
  color: var(--lc-text-3);
}

.approve-select {
  flex: 1;
}

.approve-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>

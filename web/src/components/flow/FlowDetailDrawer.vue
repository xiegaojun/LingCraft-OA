<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { approveTask, fetchFlowDetail, rejectTask, transferTask } from '@/api/flows';
import { fetchFormUserOptions } from '@/api/forms';
import { ApiError } from '@/api/http';
import type { FlowDetail, FormUserOption } from '@/types/api';
import {
  flowHistoryActionText,
  flowMultiModeLabel,
  flowNodeTypeLabel,
  flowProgressStatusLabel,
  flowStatusLabel,
  flowTaskStatusLabel,
  formatFlowFieldValue,
} from '@/views/flow/flow-format';

/**
 * 流程详情抽屉（工作台与桌面待办浮窗共用）：展示流程基本信息、审批进度、任务处理状态、
 * 业务数据（只读）与审批历史；从待办打开时可填写意见后同意、驳回（可选退回目标）或转交。
 * 审批成功后关闭抽屉并通知父组件刷新待办数据。
 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    instanceId: number | null;
    /** 从待办打开时的当前任务 id（仅该任务可处理；只读查看传 null） */
    taskId?: number | null;
    /** 当前仍可处理的待办任务 id 集合（传入时任务不在其中则隐藏审批处理面板） */
    pendingTaskIds?: number[];
  }>(),
  {
    taskId: null,
    pendingTaskIds: undefined,
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'processed', action: 'approve' | 'reject' | 'transfer'): void;
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
});

const detailLoading = ref(false);
const detailError = ref('');
const detail = ref<FlowDetail | null>(null);
/** 当前可处理的待办任务 id（打开时取自 taskId；处理成功后置空） */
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

const historyRows = computed(() => detail.value?.history ?? []);
const progressRows = computed(() => detail.value?.progress ?? []);
/** 任务处理状态（多人审批：谁同意 / 谁驳回 / 谁转交 / 谁待办 / 谁被取消） */
const taskRows = computed(() => detail.value?.tasks ?? []);
const recordFields = computed(() => detail.value?.fields ?? []);
const recordData = computed<Record<string, unknown>>(() => (detail.value?.record ?? {}) as Record<string, unknown>);
/** 当前节点驳回可选目标（默认目标在前） */
const rejectTargets = computed(() => detail.value?.rejectTargets ?? []);
/** 当前待办任务仍可处理：有任务 id、实例审批中、任务仍在待办集合中（未传集合时不额外限制） */
const canApprove = computed(() => {
  if (activeTaskId.value === null || !detail.value) return false;
  if (detail.value.instance.status !== 'running') return false;
  if (props.pendingTaskIds && !props.pendingTaskIds.includes(activeTaskId.value)) return false;
  return true;
});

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

watch(
  () => [props.modelValue, props.instanceId, props.taskId] as const,
  ([open, instanceId, taskId]) => {
    if (!open || instanceId === null) return;
    activeTaskId.value = taskId;
    comment.value = '';
    rejectTargetId.value = '';
    transferUserId.value = null;
    detailError.value = '';
    if (taskId !== null) {
      void ensureTransferUsers();
    }
    void loadDetail(instanceId);
  },
  { immediate: true },
);

async function handleApprove(): Promise<void> {
  if (activeTaskId.value === null || approving.value) return;
  approving.value = true;
  detailError.value = '';
  try {
    await approveTask(activeTaskId.value, comment.value);
    ElMessage.success('审批已同意');
    activeTaskId.value = null;
    emit('processed', 'approve');
    visible.value = false;
  } catch (error) {
    detailError.value =
      error instanceof ApiError || error instanceof Error ? error.message : '审批处理失败，请稍后重试';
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
    emit('processed', 'reject');
    visible.value = false;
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
    emit('processed', 'transfer');
    visible.value = false;
  } catch (error) {
    detailError.value = error instanceof ApiError || error instanceof Error ? error.message : '转交失败，请稍后重试';
  } finally {
    transferring.value = false;
  }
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

function onClosed(): void {
  detail.value = null;
  activeTaskId.value = null;
}
</script>

<template>
  <el-drawer
    v-model="visible"
    title="流程详情"
    size="580px"
    :append-to-body="true"
    data-testid="flow-detail-drawer"
    @closed="onClosed"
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
                {{ flowNodeTypeLabel(item.nodeType)
                }}<template v-if="item.multiMode"> · {{ flowMultiModeLabel(item.multiMode) }}</template> ·
                {{ flowProgressStatusLabel(item.status) }}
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
          <div v-if="!detail.record" class="detail-empty" data-testid="flow-record-missing">
            业务记录不存在或已删除
          </div>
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
</template>

<style scoped>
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

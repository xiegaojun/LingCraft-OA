<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { approveTask, fetchFlowDetail, rejectTask, transferTask } from '@/api/flows';
import { ApiError } from '@/api/http';
import UserPickerTrigger from '@/components/pickers/UserPickerTrigger.vue';
import { elementIconComponent } from '@/utils/menu-icons';
import type { FlowActionButton, FlowDetail, FlowRejectButton } from '@/types/api';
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
 * 业务数据（只读）与审批历史；从待办打开时可点击审批按钮组或转交处理。
 * 审批备注为节点级开关（详情 commentEnabled）：开启时点击任一审批按钮/退回按钮/转交先弹出备注输入框
 * （0/500 计数，可留空「跳过」或填写后「确认」，关闭弹窗=取消不执行）；关闭时点击直接执行不弹窗。
 * v3 实例：审批按钮组 = 当前节点全部出线快照（按钮名称/图标/目标节点），点击任一按钮沿对应出线流转
 * （指向结束=通过；指向更早审批节点=回到该节点；指向开始节点=退回发起人）；按钮不受按钮权限控制。
 * 旧版在途实例：继续展示退回按钮组（退回线）与转交。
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
/** 审批备注弹窗：草稿（0/500）、显隐与待执行动作（确认/跳过后执行；关闭弹窗=取消不执行） */
const commentDraft = ref('');
const commentDialogVisible = ref(false);
const pendingAction = ref<PendingAction | null>(null);
const approving = ref(false);
const rejecting = ref(false);
const transferring = ref(false);
const transferUserId = ref<number | null>(null);

const historyRows = computed(() => detail.value?.history ?? []);
const progressRows = computed(() => detail.value?.progress ?? []);
/** 任务处理状态（多人审批：谁同意 / 谁驳回 / 谁转交 / 谁待办 / 谁被取消） */
const taskRows = computed(() => detail.value?.tasks ?? []);
const recordFields = computed(() => detail.value?.fields ?? []);
const recordData = computed<Record<string, unknown>>(() => (detail.value?.record ?? {}) as Record<string, unknown>);
/** 当前节点驳回可选目标（默认目标在前；兼容旧后端未返回按钮组时的默认「驳回」按钮） */
const rejectTargets = computed(() => detail.value?.rejectTargets ?? []);
/** 当前节点审批按钮组（仅显示 visible 的按钮；v3 为出线快照；旧响应缺省时回退为默认「同意」按钮） */
const actionButtons = computed<FlowActionButton[]>(() => {
  const list = detail.value?.actionButtons;
  if (!Array.isArray(list)) {
    return [
      {
        edgeId: '',
        targetNodeId: '',
        targetNodeName: '',
        targetNodeType: 'end',
        buttonId: null,
        code: null,
        name: '同意',
        label: '同意',
        icon: 'CircleCheck',
        visible: true,
      },
    ];
  }
  return list.filter((button) => button.visible);
});
/** 当前节点退回按钮组（退回线各自绑定按钮；无退回线为默认「驳回」按钮） */
const rejectButtons = computed<FlowRejectButton[]>(() => {
  const list = detail.value?.rejectButtons;
  if (Array.isArray(list) && list.length > 0) {
    return list.filter((button) => button.visible);
  }
  return rejectTargets.value.map((target) => ({
    edgeId: null,
    targetNodeId: target.nodeId,
    targetNodeName: target.nodeName,
    buttonId: null,
    code: 'action:reject',
    label: '驳回',
    icon: 'CircleClose',
    visible: true,
  }));
});
/** 当前待办任务仍可处理：有任务 id、实例审批中、任务仍在待办集合中（未传集合时不额外限制） */
const canApprove = computed(() => {
  if (activeTaskId.value === null || !detail.value) return false;
  if (detail.value.instance.status !== 'running') return false;
  if (props.pendingTaskIds && !props.pendingTaskIds.includes(activeTaskId.value)) return false;
  return true;
});
/** 当前审批节点是否启用审批备注（节点级开关，默认关；旧响应缺字段时按关处理） */
const commentEnabled = computed(() => detail.value?.commentEnabled === true);
/** 待执行的审批动作（弹窗确认/跳过后执行） */
type PendingAction =
  { kind: 'approve'; button: FlowActionButton } | { kind: 'reject'; button: FlowRejectButton } | { kind: 'transfer' };
/** 弹窗上下文：触发动作的按钮名称（转交为「转交」） */
const pendingActionLabel = computed(() => {
  const action = pendingAction.value;
  if (!action) return '';
  if (action.kind === 'transfer') return '转交';
  return action.button.label || (action.kind === 'approve' ? action.button.name : '');
});

async function loadDetail(instanceId: number): Promise<void> {
  detailLoading.value = true;
  detailError.value = '';
  try {
    detail.value = await fetchFlowDetail(instanceId);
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
    commentDraft.value = '';
    pendingAction.value = null;
    commentDialogVisible.value = false;
    transferUserId.value = null;
    detailError.value = '';
    void loadDetail(instanceId);
  },
  { immediate: true },
);

/** 审批按钮是否显示目标节点后缀：多个按钮或退回发起人（指向开始节点）时提示流转去向 */
function showTargetSuffix(button: FlowActionButton): boolean {
  return Boolean(button.targetNodeName) && (actionButtons.value.length > 1 || button.targetNodeType === 'start');
}

/**
 * 审批动作统一入口（审批按钮 / 退回按钮 / 转交）：
 * 节点未启用审批备注时直接执行（与既有行为一致，不弹窗）；
 * 启用时先弹出审批备注输入框，确认（携带备注）或跳过（不带备注）后继续执行，关闭弹窗则取消不执行。
 */
function requestAction(action: PendingAction): void {
  if (activeTaskId.value === null) return;
  if (action.kind === 'transfer' && transferUserId.value === null) {
    detailError.value = '请选择转交目标用户';
    return;
  }
  if (!commentEnabled.value) {
    void runAction(action, null);
    return;
  }
  pendingAction.value = action;
  commentDraft.value = '';
  commentDialogVisible.value = true;
}

/** 弹窗「确认」：携带填写的审批备注执行（留空等同跳过） */
function confirmComment(): void {
  void submitPendingAction(commentDraft.value);
}

/** 弹窗「跳过」：不带审批备注直接执行 */
function skipComment(): void {
  void submitPendingAction(null);
}

async function submitPendingAction(rawComment: string | null): Promise<void> {
  const action = pendingAction.value;
  if (!action) return;
  pendingAction.value = null;
  commentDialogVisible.value = false;
  const text = rawComment && rawComment.trim() ? rawComment.trim() : null;
  await runAction(action, text);
}

/** 弹窗显隐变化：关闭（× / ESC）视为取消待执行动作，不触发审批 */
function onCommentDialogVisibleChange(value: boolean): void {
  commentDialogVisible.value = value;
  if (!value) {
    pendingAction.value = null;
    commentDraft.value = '';
  }
}

async function runAction(action: PendingAction, comment: string | null): Promise<void> {
  if (activeTaskId.value === null) return;
  detailError.value = '';
  if (action.kind === 'approve') {
    if (approving.value) return;
    approving.value = true;
    try {
      const button = action.button;
      // 沿该按钮对应的出线流转（edgeId 为空时后端按单出线/旧版默认处理）
      await approveTask(activeTaskId.value, comment ?? undefined, button.edgeId || null);
      activeTaskId.value = null;
      // 按目标节点语义提示与刷新：指向开始节点=退回发起人；指向结束节点=通过完成；其余=提交/回到审批节点
      if (button.targetNodeType === 'start') {
        ElMessage.success('已退回发起人');
        emit('processed', 'reject');
      } else if (button.targetNodeType === 'end') {
        ElMessage.success('审批已通过');
        emit('processed', 'approve');
      } else {
        ElMessage.success('审批已提交');
        emit('processed', 'approve');
      }
      visible.value = false;
    } catch (error) {
      detailError.value =
        error instanceof ApiError || error instanceof Error ? error.message : '审批处理失败，请稍后重试';
    } finally {
      approving.value = false;
    }
    return;
  }
  if (action.kind === 'reject') {
    if (rejecting.value) return;
    rejecting.value = true;
    try {
      const button = action.button;
      // 退回到该按钮对应退回线的目标节点（默认「驳回」退回默认目标）
      await rejectTask(activeTaskId.value, {
        comment: comment ?? undefined,
        targetNodeId: button.targetNodeId || null,
        edgeId: button.edgeId ?? null,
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
    return;
  }
  if (transferring.value) return;
  transferring.value = true;
  try {
    // 转交：把当前待办交给所选启用用户
    await transferTask(activeTaskId.value, {
      targetUserId: transferUserId.value as number,
      comment: comment ?? undefined,
    });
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
            <el-table-column label="审批备注" min-width="96" show-overflow-tooltip>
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
            <el-table-column label="审批备注" min-width="100" show-overflow-tooltip>
              <template #default="{ row }">{{ row.comment || '—' }}</template>
            </el-table-column>
            <el-table-column prop="createdAt" label="时间" width="132" show-overflow-tooltip />
          </el-table>
        </section>

        <section v-if="canApprove" class="detail-section approve-section" data-testid="flow-approve-panel">
          <h4 class="section-title">审批处理</h4>
          <div class="approve-row">
            <span class="approve-label">转交给</span>
            <UserPickerTrigger
              v-model="transferUserId"
              class="approve-select"
              dialog-title="选择转交接收人"
              placeholder="选择接收人"
              testid="flow-transfer-user-select"
            />
          </div>
          <div v-if="actionButtons.length > 0" class="approve-actions" data-testid="flow-action-buttons">
            <el-button
              v-for="(button, index) in actionButtons"
              :key="`action-${button.edgeId}-${index}`"
              :type="button.targetNodeType === 'start' ? 'danger' : 'primary'"
              :plain="button.targetNodeType === 'start'"
              size="small"
              :loading="approving"
              :title="button.targetNodeName ? `流转至：${button.targetNodeName}` : undefined"
              :data-testid="actionButtons.length === 1 ? 'flow-approve-submit' : 'flow-action-btn'"
              :data-edge-id="button.edgeId"
              :data-target-node-id="button.targetNodeId"
              :data-target-node-type="button.targetNodeType"
              @click="requestAction({ kind: 'approve', button })"
            >
              <el-icon v-if="button.icon" class="btn-icon">
                <component :is="elementIconComponent(button.icon)" />
              </el-icon>
              <span>{{ button.label || button.name }}</span>
              <span v-if="showTargetSuffix(button)" class="btn-target">→ {{ button.targetNodeName }}</span>
            </el-button>
          </div>
          <div v-if="rejectButtons.length > 0" class="approve-actions" data-testid="flow-reject-buttons">
            <el-button
              v-for="(button, index) in rejectButtons"
              :key="`reject-${button.edgeId ?? 'default'}-${index}`"
              type="danger"
              plain
              size="small"
              :loading="rejecting"
              :title="`退回至：${button.targetNodeName}`"
              :data-testid="rejectButtons.length === 1 ? 'flow-reject-submit' : 'flow-reject-btn'"
              :data-edge-id="button.edgeId ?? ''"
              :data-target-node-id="button.targetNodeId"
              @click="requestAction({ kind: 'reject', button })"
            >
              <el-icon v-if="button.icon" class="btn-icon">
                <component :is="elementIconComponent(button.icon)" />
              </el-icon>
              <span>{{ button.label }}</span>
              <span v-if="button.edgeId !== null" class="btn-target">→ {{ button.targetNodeName }}</span>
            </el-button>
            <el-button
              plain
              size="small"
              :loading="transferring"
              data-testid="flow-transfer-submit"
              @click="requestAction({ kind: 'transfer' })"
            >
              转交
            </el-button>
          </div>
          <div v-else class="approve-actions">
            <el-button
              plain
              size="small"
              :loading="transferring"
              data-testid="flow-transfer-submit"
              @click="requestAction({ kind: 'transfer' })"
            >
              转交
            </el-button>
          </div>
        </section>
      </template>
    </div>
  </el-drawer>

  <!-- 审批备注输入弹窗（节点开启「启用审批备注」时点击审批按钮/退回按钮/转交先弹出；关闭=取消不执行） -->
  <el-dialog
    :model-value="commentDialogVisible"
    title="填写审批备注"
    width="480px"
    append-to-body
    destroy-on-close
    :close-on-click-modal="false"
    @update:model-value="onCommentDialogVisibleChange"
  >
    <div class="comment-dialog-body" data-testid="flow-comment-dialog">
      <div class="comment-dialog-context">
        <span>节点：{{ detail?.instance.currentNodeName || '—' }}</span>
        <el-tag v-if="pendingActionLabel" size="small" type="success">{{ pendingActionLabel }}</el-tag>
      </div>
      <div class="comment-dialog-label-row">
        <span>审批备注</span>
        <span>选填 · 最多 500 字</span>
      </div>
      <el-input
        v-model="commentDraft"
        type="textarea"
        :rows="4"
        maxlength="500"
        show-word-limit
        placeholder="请输入审批备注（可跳过），说明同意依据、退回原因或需补充的材料…"
        data-testid="flow-comment-input"
      />
    </div>
    <template #footer>
      <div class="comment-dialog-footer">
        <span class="comment-dialog-note">跳过则不写入审批备注</span>
        <el-button data-testid="flow-comment-skip" @click="skipComment">跳过</el-button>
        <el-button type="primary" data-testid="flow-comment-confirm" @click="confirmComment">确认</el-button>
      </div>
    </template>
  </el-dialog>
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

.btn-icon {
  margin-right: 4px;
}

.btn-target {
  margin-left: 4px;
  font-size: 11px;
  opacity: 0.85;
}

.approve-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.comment-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.comment-dialog-context {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--lc-text-3);
}

.comment-dialog-label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.comment-dialog-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.comment-dialog-note {
  margin-right: auto;
  font-size: 12px;
  color: var(--lc-text-muted);
}
</style>

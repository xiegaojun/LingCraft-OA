<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  approveTask,
  fetchDoneTasks,
  fetchFlowDetail,
  fetchStartedInstances,
  fetchTodoTasks,
} from '@/api/flows';
import { ApiError } from '@/api/http';
import type {
  FlowDetail,
  FlowDoneItem,
  FlowInstanceItem,
  FlowTodoItem,
} from '@/types/api';
import {
  flowActionLabel,
  flowMultiModeLabel,
  flowNodeTypeLabel,
  flowProgressStatusLabel,
  flowStatusLabel,
  flowTaskStatusLabel,
  formatFlowFieldValue,
} from './flow-format';

/**
 * 流程中心（内置菜单 flow-center 窗口）：我的待办 / 我的已办 / 我发起的 三个页签。
 * 流程详情抽屉展示业务数据（只读）、审批进度与审批历史；待办任务可填写审批意见后同意。
 */
defineProps<{
  menu?: unknown;
}>();

type CenterTab = 'todo' | 'done' | 'started';

const activeTab = ref<CenterTab>('todo');
const loading = ref(false);
const loadError = ref('');
const todoList = ref<FlowTodoItem[]>([]);
const doneList = ref<FlowDoneItem[]>([]);
const startedList = ref<FlowInstanceItem[]>([]);

const detailVisible = ref(false);
const detailLoading = ref(false);
const detailError = ref('');
const detail = ref<FlowDetail | null>(null);
/** 从「我的待办」打开详情时的当前任务 id（仅该任务可处理） */
const activeTaskId = ref<number | null>(null);
const comment = ref('');
const approving = ref(false);

const historyRows = computed(() => detail.value?.history ?? []);
const progressRows = computed(() => detail.value?.progress ?? []);
/** 任务处理状态（多人审批：谁同意 / 谁待办 / 谁被或签取消） */
const taskRows = computed(() => detail.value?.tasks ?? []);
const recordFields = computed(() => detail.value?.fields ?? []);
const recordData = computed<Record<string, unknown>>(() => (detail.value?.record ?? {}) as Record<string, unknown>);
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
    const [todo, done, started] = await Promise.all([fetchTodoTasks(), fetchDoneTasks(), fetchStartedInstances()]);
    todoList.value = todo;
    doneList.value = done;
    startedList.value = started;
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
  detailError.value = '';
  detailVisible.value = true;
  await loadDetail(instanceId);
}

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

function statusTagType(status: string): 'warning' | 'success' | 'info' {
  if (status === 'approved') return 'success';
  if (status === 'running') return 'warning';
  return 'info';
}

function taskStatusTagType(status: string): 'warning' | 'success' | 'info' {
  if (status === 'approved') return 'success';
  if (status === 'pending') return 'warning';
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
          <el-table-column label="操作" width="100" align="center" fixed="right">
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
              <el-table-column prop="nodeName" label="节点" width="96" show-overflow-tooltip />
              <el-table-column prop="operatorName" label="操作人" width="84" show-overflow-tooltip />
              <el-table-column label="动作" width="60" align="center">
                <template #default="{ row }">{{ flowActionLabel(row.action) }}</template>
              </el-table-column>
              <el-table-column label="审批意见" min-width="110" show-overflow-tooltip>
                <template #default="{ row }">{{ row.comment || '—' }}</template>
              </el-table-column>
              <el-table-column prop="createdAt" label="时间" width="140" show-overflow-tooltip />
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

.center-error {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border-radius: 10px;
  font-size: 13px;
  color: #b91c1c;
  background: rgba(254, 226, 226, 0.8);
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
  color: #0f172a;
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
  color: #64748b;
}

.info-grid dd,
.record-grid dd {
  margin: 0;
  color: #0f172a;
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
  border: 1px solid #cbd5e1;
  color: #475569;
  background: #f8fafc;
}

.progress-item.progress-done {
  border-color: #86efac;
  color: #166534;
  background: #f0fdf4;
}

.progress-item.progress-current {
  border-color: #fbbf24;
  color: #92400e;
  background: #fffbeb;
  font-weight: 600;
}

.progress-mark {
  font-size: 11px;
}

.progress-meta {
  color: #64748b;
  font-weight: 400;
}

.detail-empty {
  font-size: 13px;
  color: #64748b;
}

.approve-section {
  padding: 10px 12px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #f8fafc;
}

.approve-actions {
  display: flex;
  justify-content: flex-end;
}
</style>

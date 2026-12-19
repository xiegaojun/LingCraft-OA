<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { fetchRecordFlowDetail } from '@/api/flows';
import { ApiError } from '@/api/http';
import type { FlowDetail } from '@/types/api';
import {
  flowHistoryActionText,
  flowMultiModeLabel,
  flowNodeTypeLabel,
  flowProgressStatusLabel,
  flowStatusLabel,
} from '@/views/flow/flow-format';

/**
 * 审批记录业务组件（只读）：按当前记录（flow_instance_id / 最新实例）展示当前流程进度与历史审批记录；
 * 无记录或无流程实例时显示空态；不参与保存入参。数据经表单记录审批记录接口读取（仅需登录）。
 */
const props = defineProps<{
  formId: number | null;
  recordId: number | null;
  /** 当前记录的流程实例 id（提交审批后变化时刷新） */
  flowInstanceId?: number | null;
  title?: string;
}>();

const loading = ref(false);
const error = ref('');
const detail = ref<FlowDetail | null>(null);

const heading = computed(() => (props.title && props.title.trim()) || '审批记录');
const progressRows = computed(() => detail.value?.progress ?? []);
const historyRows = computed(() => detail.value?.history ?? []);

async function load(): Promise<void> {
  error.value = '';
  if (!props.formId || !props.recordId) {
    detail.value = null;
    return;
  }
  loading.value = true;
  try {
    detail.value = await fetchRecordFlowDetail(props.formId, props.recordId);
  } catch (err) {
    detail.value = null;
    error.value = err instanceof ApiError || err instanceof Error ? err.message : '审批记录加载失败';
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.formId, props.recordId, props.flowInstanceId] as const,
  () => {
    void load();
  },
  { immediate: true },
);

function progressMark(status: string): string {
  if (status === 'done') return '✓';
  if (status === 'current') return '●';
  return '○';
}

function statusTagType(status: string): 'warning' | 'success' | 'danger' | 'info' {
  if (status === 'approved') return 'success';
  if (status === 'running') return 'warning';
  if (status === 'rejected') return 'danger';
  return 'info';
}
</script>

<template>
  <section class="approval-record" data-testid="approval-record">
    <header class="approval-record-header">
      <h4 class="approval-record-title" data-testid="approval-record-title">{{ heading }}</h4>
      <template v-if="detail">
        <el-tag size="small" :type="statusTagType(detail.instance.status)" data-testid="approval-record-status">
          {{ flowStatusLabel(detail.instance.status) }}
        </el-tag>
        <span class="approval-record-meta" data-testid="approval-record-flow-name">{{
          detail.instance.flowName
        }}</span>
      </template>
    </header>

    <el-alert
      v-if="error"
      :title="error"
      type="error"
      show-icon
      :closable="false"
      data-testid="approval-record-error"
    />
    <div
      v-else-if="!props.recordId || !detail"
      class="approval-record-empty"
      :data-testid="loading ? 'approval-record-loading' : 'approval-record-empty'"
    >
      {{
        loading
          ? '加载中…'
          : !props.recordId
            ? '保存记录并提交审批后显示审批进度与历史'
            : '暂无审批记录（尚未提交审批）'
      }}
    </div>
    <template v-else>
      <div class="approval-record-section">
        <div class="approval-record-subtitle">审批进度</div>
        <ol class="progress-list" data-testid="approval-record-progress">
          <li
            v-for="item in progressRows"
            :key="item.nodeId"
            class="progress-item"
            :class="`progress-${item.status}`"
            :data-status="item.status"
            :data-node-name="item.nodeName"
            data-testid="approval-record-progress-item"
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
      </div>
      <div class="approval-record-section">
        <div class="approval-record-subtitle">审批历史</div>
        <el-table
          :data="historyRows"
          row-key="id"
          size="small"
          border
          empty-text="暂无审批记录"
          data-testid="approval-record-history"
        >
          <el-table-column prop="nodeName" label="节点" width="96" show-overflow-tooltip />
          <el-table-column prop="operatorName" label="操作人" width="90" show-overflow-tooltip />
          <el-table-column label="动作" width="110" align="center">
            <template #default="{ row }">
              <span data-testid="approval-record-history-action">{{ flowHistoryActionText(row) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="审批意见" min-width="100" show-overflow-tooltip>
            <template #default="{ row }">{{ row.comment || '—' }}</template>
          </el-table-column>
          <el-table-column prop="createdAt" label="时间" width="140" show-overflow-tooltip />
        </el-table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.approval-record {
  margin-bottom: 14px;
  padding: 10px 12px 12px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.approval-record-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.approval-record-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.approval-record-meta {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.approval-record-empty {
  font-size: 13px;
  color: var(--lc-text-muted);
}

.approval-record-section {
  margin-top: 8px;
}

.approval-record-subtitle {
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--lc-text-2);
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
</style>

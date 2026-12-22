<script setup lang="ts">
import { computed } from 'vue';
import type { ReleaseEventItem, ReleaseOverview, ReleaseVersionItem } from '@/api/release';
import {
  actionLabel,
  eventsForVersion,
  formatBytes,
  formatDateTime,
  metaBool,
  metaString,
  shortFingerprint,
} from '../utils';

const props = defineProps<{
  envLabel: string;
  row: ReleaseVersionItem;
  overview: ReleaseOverview | null;
}>();

const emit = defineEmits<{
  close: [];
  viewTask: [taskId: string];
}>();

const related = computed(() => eventsForVersion(props.overview?.events ?? [], props.row));
const displayEvents = computed<ReleaseEventItem[]>(() =>
  related.value.length > 0 ? related.value : (props.overview?.events ?? []).slice(0, 10),
);
const isFallback = computed(() => related.value.length === 0 && displayEvents.value.length > 0);

const statusText = computed(() =>
  props.row.isCurrent ? '运行中' : props.row.packageDeleted ? '已物理删除' : '可切换',
);

function taskIdOf(ev: ReleaseEventItem): string | null {
  if (typeof ev.taskId === 'string' && ev.taskId) return ev.taskId;
  if (typeof ev.id === 'string') {
    const m = /^(task-[A-Za-z0-9_-]+)-\d+-(success|failed)$/.exec(ev.id);
    if (m) return m[1];
  }
  return null;
}
</script>

<template>
  <div class="rm-overlay drawer-align" data-testid="release-ledger-overlay" @click.self="emit('close')">
    <div class="rm-drawer" data-testid="release-ledger-drawer">
      <div class="rm-modal-head">
        <h3>
          部署台账详情 · <span class="mono">{{ row.id }}</span>
        </h3>
        <button type="button" class="rm-modal-close" aria-label="关闭台账抽屉" @click="emit('close')">✕</button>
      </div>
      <div class="rm-modal-body">
        <div class="rm-card" style="margin-bottom: 12px">
          <div class="rm-kv-grid" style="grid-template-columns: 1fr 1fr">
            <div>
              目标环境：<b>{{ envLabel }}</b>
            </div>
            <div>
              当前状态：<b>{{ statusText }}</b>
            </div>
            <div style="grid-column: 1 / -1">
              版本备注：<b>{{ row.remark || '—' }}</b>
            </div>
            <div>
              Git 提交：<b class="mono">{{ row.gitSha || '—' }}</b
              ><span v-if="metaBool(row.meta, 'dirty')"> (dirty)</span>
            </div>
            <div>
              构建时间：<b class="mono">{{ formatDateTime(row.buildTime) }}</b>
            </div>
            <div>
              包校验：<b class="mono">SHA-256 {{ shortFingerprint(row.sha256) }}</b>
            </div>
            <div>
              包体积：<b class="mono">{{ row.packageDeleted ? '—（已删除）' : formatBytes(row.sizeBytes) }}</b>
            </div>
            <div v-if="metaString(row.meta, 'createdBy')" style="grid-column: 1 / -1">
              构建人：<b>{{ metaString(row.meta, 'createdBy') }}</b>
            </div>
          </div>
        </div>

        <div class="rm-field-label">部署台账事件时间线</div>
        <div v-if="isFallback" class="rm-subline" style="margin-bottom: 8px">
          该版本暂无直接关联事件，以下展示当前环境最近台账记录：
        </div>
        <div v-if="displayEvents.length === 0" class="rm-card rm-muted" style="padding: 18px; text-align: center">
          暂无台账事件记录
        </div>
        <div v-else class="rm-timeline" data-testid="ledger-timeline">
          <div
            v-for="(ev, idx) in displayEvents"
            :key="String(ev.id || idx)"
            class="rm-tl-item"
            :class="ev.status === 'failed' ? 'fail' : 'ok'"
          >
            <div class="rm-row" style="flex-wrap: wrap; gap: 6px">
              <span class="rm-strong">{{ actionLabel(ev.action, ev.actionLabel) }}</span>
              <span class="rm-badge" :class="ev.status === 'failed' ? 'red' : 'green'">{{
                ev.status === 'failed' ? '失败' : '成功'
              }}</span>
              <span class="rm-subline mono" style="margin-top: 0">{{ formatDateTime(ev.time) }}</span>
            </div>
            <div class="rm-subline">
              操作人 {{ ev.operator || '—' }}
              <template v-if="typeof ev.durationMs === 'number'">
                · 耗时 {{ (ev.durationMs / 1000).toFixed(1) }}s</template
              >
              <template v-if="ev.releaseId && ev.releaseId !== row.id"> · 关联版本 {{ ev.releaseId }}</template>
            </div>
            <div
              v-if="ev.note || ev.error || ev.backupFile || ev.domain"
              class="rm-subline mono"
              style="word-break: break-all"
            >
              {{
                ev.note ||
                ev.error ||
                (ev.backupFile ? `备份：${ev.backupFile}` : '') ||
                (ev.domain ? `域名：${ev.domain}（${ev.sslMode || ''}）` : '')
              }}
            </div>
            <div v-if="taskIdOf(ev)" style="margin-top: 4px">
              <button
                type="button"
                class="rm-btn text"
                data-testid="ledger-view-task-btn"
                @click="emit('viewTask', taskIdOf(ev)!)"
              >
                查看任务日志
              </button>
            </div>
          </div>
        </div>
      </div>
      <div class="rm-modal-foot">
        <span class="rm-muted" style="font-size: 11.5px">历史事件永久保留，不随版本包物理删除而抹除</span>
        <button type="button" class="rm-btn" data-testid="ledger-close-btn" @click="emit('close')">关闭</button>
      </div>
    </div>
  </div>
</template>

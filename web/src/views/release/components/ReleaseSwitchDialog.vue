<script setup lang="ts">
import { computed, ref } from 'vue';
import { switchReleaseVersion, type ReleaseEnvKey, type ReleaseOverview, type ReleaseVersionItem } from '@/api/release';
import { actionLabel, formatDateTime, latestDeployAttemptFailed, latestDeployEvent, shortGitSha } from '../utils';

const props = defineProps<{
  envKey: ReleaseEnvKey;
  envLabel: string;
  overview: ReleaseOverview | null;
  target: ReleaseVersionItem;
  targetHadFailure?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  started: [payload: { taskId: string; envKey: ReleaseEnvKey; title: string }];
}>();

const confirmAck = ref(false);
const submitting = ref(false);
const errorMsg = ref('');

const currentRow = computed(() => props.overview?.versions.find((v) => v.isCurrent) ?? null);
const currentEvent = computed(() => latestDeployEvent(props.overview?.events ?? [], props.overview?.currentReleaseId));
const hadFailure = computed(
  () => props.targetHadFailure ?? latestDeployAttemptFailed(props.overview?.events ?? [], props.target.id),
);

async function onConfirm(): Promise<void> {
  if (!confirmAck.value || submitting.value) return;
  submitting.value = true;
  errorMsg.value = '';
  try {
    const { taskId } = await switchReleaseVersion({
      envKey: props.envKey,
      releaseId: props.target.id,
      confirmNoDbRollback: true,
    });
    emit('started', {
      taskId,
      envKey: props.envKey,
      title: `正在切换到版本 ${props.target.id}（${props.envLabel}）`,
    });
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '发起版本切换失败';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="rm-overlay" data-testid="release-switch-overlay" @click.self="emit('close')">
    <div class="rm-modal w620" data-testid="release-switch-dialog">
      <div class="rm-modal-head">
        <h3>
          版本切换 / 回退确认
          <span class="rm-badge" :class="envKey === 'prod' ? 'red' : 'amber'">{{ envLabel }}</span>
        </h3>
        <button type="button" class="rm-modal-close" aria-label="关闭切换弹窗" @click="emit('close')">✕</button>
      </div>
      <div class="rm-modal-body">
        <div v-if="hadFailure" class="rm-banner warn" style="margin-bottom: 10px" data-testid="switch-failure-warning">
          该版本上次部署/健康检查未通过（当前版本已自动回退保护）。请确认已修复问题或了解风险后再切换。
        </div>
        <div v-if="errorMsg" class="rm-banner danger" data-testid="release-switch-error">{{ errorMsg }}</div>
        <div class="rm-text-2" style="margin-bottom: 6px">
          将 {{ envLabel }} 当前运行程序直接切换到已留存版本包（不重新构建、不依赖开发机留存）：
        </div>
        <div class="rm-compare-box">
          <div class="rm-compare-card">
            <div class="rm-subline">当前运行版本</div>
            <div class="mono rm-strong" style="margin-top: 4px">{{ overview?.currentReleaseId || '未部署' }}</div>
            <div class="rm-subline">{{ currentRow?.remark || '—' }}</div>
            <div class="rm-subline mono">
              Git {{ shortGitSha(currentRow?.gitSha) }} · {{ formatDateTime(currentRow?.buildTime) }}
            </div>
          </div>
          <div class="rm-arrow">→</div>
          <div class="rm-compare-card target">
            <div class="rm-subline rm-signal-text">目标指定版本</div>
            <div class="mono rm-strong" style="margin-top: 4px" data-testid="switch-target-id">{{ target.id }}</div>
            <div class="rm-subline">{{ target.remark || '—' }}</div>
            <div class="rm-subline mono">
              Git {{ shortGitSha(target.gitSha) }} · {{ formatDateTime(target.buildTime) }}
            </div>
          </div>
        </div>
        <div v-if="currentEvent" class="rm-subline" style="margin-bottom: 10px">
          上次部署：{{ actionLabel(currentEvent.action, currentEvent.actionLabel) }} ·
          {{ formatDateTime(currentEvent.time) }}
        </div>
        <div class="rm-check-list" style="margin-bottom: 12px">
          <div>切换前自动备份当前数据库（保留最近 20 份）</div>
          <div>独立系统任务脱离业务进程执行</div>
          <div>切换后重启本环境后端并做健康检查</div>
          <div>失败自动切回原版本并重启恢复</div>
        </div>
        <div class="rm-banner danger" style="margin-bottom: 12px">
          版本切换只改变程序，<b>不回滚数据库结构与业务数据</b>。若当前版本曾执行过字段类型修改（MODIFY
          COLUMN）或写入新格式配置，旧代码可能不兼容。
        </div>
        <label class="rm-row" style="cursor: pointer; color: var(--lc-text-2); font-size: 12.5px">
          <input v-model="confirmAck" type="checkbox" class="rm-checkbox" data-testid="switch-confirm-checkbox" />
          我已了解数据库不随版本自动回退，并确认目标版本兼容当前数据库
        </label>
      </div>
      <div class="rm-modal-foot">
        <span class="rm-muted" style="font-size: 11.5px">切换完成后所有已打开页面将收到「新版本发布，请刷新」提示</span>
        <div class="rm-row">
          <button type="button" class="rm-btn" @click="emit('close')">取消</button>
          <button
            type="button"
            class="rm-btn primary"
            data-testid="release-switch-confirm-btn"
            :disabled="!confirmAck || submitting"
            @click="onConfirm"
          >
            {{ submitting ? '正在发起切换…' : '确认切换到该版本' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

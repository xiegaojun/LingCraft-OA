<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { promoteRelease, type ReleaseEnvSummary, type ReleaseOverview, type ReleaseVersionItem } from '@/api/release';
import { formatBytes, formatDateTime, shortFingerprint, shortGitSha } from '../utils';

const props = defineProps<{
  overview: ReleaseOverview | null;
  prodEnv: ReleaseEnvSummary | null;
}>();

const emit = defineEmits<{
  close: [];
  started: [payload: { taskId: string; envKey: 'prod'; title: string }];
}>();

const candidates = computed<ReleaseVersionItem[]>(() => {
  const list = (props.overview?.versions ?? []).filter((v) => !v.packageDeleted);
  return [...list].sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return b.id.localeCompare(a.id);
  });
});

const selectedReleaseId = ref('');
watch(
  candidates,
  (list) => {
    if (!list.some((c) => c.id === selectedReleaseId.value)) {
      selectedReleaseId.value =
        list.find((c) => c.isCurrent)?.id ?? props.overview?.currentReleaseId ?? list[0]?.id ?? '';
    }
  },
  { immediate: true },
);

const selectedRow = computed(() => candidates.value.find((c) => c.id === selectedReleaseId.value) ?? null);
const confirmAck = ref(false);
const submitting = ref(false);
const errorMsg = ref('');

async function onConfirm(): Promise<void> {
  if (!confirmAck.value || submitting.value || !selectedReleaseId.value) return;
  submitting.value = true;
  errorMsg.value = '';
  try {
    const { taskId } = await promoteRelease({
      sourceEnv: 'test',
      targetEnv: 'prod',
      releaseId: selectedReleaseId.value,
      confirmNoDbRollback: true,
    });
    emit('started', {
      taskId,
      envKey: 'prod',
      title: `正在将版本推送到生产环境（${selectedReleaseId.value}）`,
    });
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '发起推送到生产环境失败';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="rm-overlay" data-testid="release-push-prod-overlay" @click.self="emit('close')">
    <div class="rm-modal w620" data-testid="release-push-prod-dialog">
      <div class="rm-modal-head">
        <h3>
          推送到生产环境
          <span class="rm-badge red">生产环境 · 谨慎</span>
        </h3>
        <button type="button" class="rm-modal-close" aria-label="关闭推送生产弹窗" @click="emit('close')">✕</button>
      </div>
      <div class="rm-modal-body">
        <div v-if="errorMsg" class="rm-banner danger" data-testid="release-push-prod-error">
          <span class="rm-banner-icon">!</span>
          <span>{{ errorMsg }}</span>
        </div>
        <div class="rm-text-2" style="margin-bottom: 10px">
          将测试环境留存的版本包原样推送到生产环境并立即切换上线（不重新构建、不依赖开发机留存）：
        </div>

        <div class="rm-field">
          <label class="rm-field-label">选择要推送的测试版本包（默认当前测试运行版本）</label>
          <select
            v-model="selectedReleaseId"
            class="rm-input"
            style="width: 100%"
            data-testid="release-push-prod-select"
            :disabled="candidates.length === 0 || submitting"
          >
            <option v-for="v in candidates" :key="v.id" :value="v.id">
              {{ v.id }}{{ v.isCurrent ? '（当前测试运行版本）' : '' }}{{ v.remark ? ` · ${v.remark}` : '' }}
            </option>
          </select>
          <div v-if="candidates.length === 0" class="rm-subline" data-testid="release-push-prod-empty">
            测试环境暂无可推送的留存版本包
          </div>
          <div v-else-if="selectedRow" class="rm-subline" style="margin-top: 6px">
            {{ selectedRow.remark || '无备注' }} · Git {{ shortGitSha(selectedRow.gitSha) }} ·
            {{ formatDateTime(selectedRow.buildTime) }}
            <template v-if="selectedRow.sizeBytes"> · 约 {{ formatBytes(selectedRow.sizeBytes) }}</template>
          </div>
        </div>

        <div class="rm-compare-box">
          <div class="rm-compare-card">
            <div class="rm-subline">源版本（测试环境）</div>
            <div class="mono rm-strong" style="margin-top: 4px" data-testid="release-push-prod-source-id">
              {{ selectedReleaseId || '—' }}
            </div>
            <div class="rm-subline">{{ selectedRow?.remark || '—' }}</div>
            <div class="rm-subline mono">SHA-256 {{ shortFingerprint(selectedRow?.sha256) }}</div>
          </div>
          <div class="rm-arrow">→</div>
          <div class="rm-compare-card target">
            <div class="rm-subline rm-signal-text">目标环境</div>
            <div class="rm-strong" style="margin-top: 4px">生产环境</div>
            <div class="rm-subline mono">{{ prodEnv?.domain || '—' }}</div>
            <div class="rm-subline">确认后立即切换生产运行版本</div>
          </div>
        </div>

        <div class="rm-check-list" style="margin-bottom: 12px">
          <div>源目录与元数据校验后由受控 root wrapper 原子安装版本包（排除运行期目录）</div>
          <div>推送前自动备份生产数据库（保留最近 20 份）</div>
          <div>切换后重启生产后端并做健康检查，失败自动滚回上一版本</div>
        </div>
        <div class="rm-banner danger" style="margin-bottom: 12px">
          推送只改变程序版本，<b>不回滚生产数据库结构与业务数据</b>；生产环境将立即切换到所选版本。
        </div>
        <label class="rm-row" style="cursor: pointer; color: var(--lc-text-2); font-size: 12.5px">
          <input v-model="confirmAck" type="checkbox" class="rm-checkbox" data-testid="push-prod-confirm-checkbox" />
          我已了解生产环境将立即切换且数据库不随版本自动回滚，并确认所选版本已在测试环境验收
        </label>
      </div>
      <div class="rm-modal-foot">
        <span class="rm-muted" style="font-size: 11.5px"
          >推送完成后生产环境已打开页面将收到「新版本发布，请刷新」提示</span
        >
        <div class="rm-row">
          <button type="button" class="rm-btn" @click="emit('close')">取消</button>
          <button
            type="button"
            class="rm-btn primary"
            data-testid="release-push-prod-confirm-btn"
            :disabled="!confirmAck || !selectedReleaseId || submitting"
            @click="onConfirm"
          >
            {{ submitting ? '正在发起推送…' : '确认推送到生产环境' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

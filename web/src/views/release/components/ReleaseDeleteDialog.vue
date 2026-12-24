<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { deleteReleaseVersions, type ReleaseEnvKey, type ReleaseOverview } from '@/api/release';
import { formatBytes } from '../utils';

const props = defineProps<{
  envKey: ReleaseEnvKey;
  envLabel: string;
  overview: ReleaseOverview | null;
  releaseIds: string[];
}>();

const emit = defineEmits<{
  close: [];
  done: [];
  refreshNeeded: [];
}>();

const deleteAck = ref(false);
const submitting = ref(false);
const errorMsg = ref('');

const list = computed(() => {
  const all = props.overview?.versions ?? [];
  return props.releaseIds
    .map((id) => all.find((v) => v.id === id))
    .filter((v): v is NonNullable<typeof v> => Boolean(v && !v.isCurrent && !v.packageDeleted));
});

const exclusiveSumText = computed(() => {
  if (list.value.length === 0 || list.value.some((v) => v.exclusiveBytes === null || v.exclusiveBytes === undefined)) {
    return '—';
  }
  return formatBytes(list.value.reduce((sum, v) => sum + Number(v.exclusiveBytes), 0));
});
const diskFreeText = computed(() => formatBytes(props.overview?.serverStats?.diskFreeBytes ?? null));

async function onConfirm(): Promise<void> {
  if (!deleteAck.value || submitting.value || list.value.length === 0) return;
  submitting.value = true;
  errorMsg.value = '';
  try {
    const res = await deleteReleaseVersions({
      envKey: props.envKey,
      releaseIds: list.value.map((v) => v.id),
    });
    ElMessage.success(`已物理删除 ${res.deletedCount} 个版本目录`);
    emit('done');
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '物理删除失败';
    emit('refreshNeeded');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="rm-overlay" data-testid="release-delete-overlay" @click.self="emit('close')">
    <div class="rm-modal w620" data-testid="release-delete-dialog">
      <div class="rm-modal-head">
        <h3 class="rm-danger-text">物理删除服务器版本包</h3>
        <button type="button" class="rm-modal-close" aria-label="关闭删除弹窗" @click="emit('close')">✕</button>
      </div>
      <div class="rm-modal-body">
        <div class="rm-banner danger">
          <b>永久删除警告</b>：将永久删除所选版本目录（不影响数据库、上传文件、SSL
          证书与备份）。跨版本硬链接共享的文件在仍有其他版本引用时保留磁盘数据。删除后历史部署台账保留。
        </div>
        <div v-if="errorMsg" class="rm-banner danger" data-testid="release-delete-error">{{ errorMsg }}</div>
        <div class="rm-card" style="padding: 4px 10px; margin-bottom: 10px" data-testid="release-delete-list">
          <div v-if="list.length === 0" class="rm-muted" style="padding: 10px 2px">所选版本均已删除或不可删除</div>
          <div
            v-for="p in list"
            :key="p.id"
            class="rm-row"
            style="padding: 8px 2px; border-bottom: 1px solid var(--lc-border); flex-wrap: wrap"
          >
            <span class="mono rm-strong" style="flex: 1; word-break: break-all">{{ p.id }}</span>
            <span v-if="p.id === overview?.previousReleaseId || p.isPrevious" class="rm-badge amber"
              >上一回退版本 · 删后不可快速回退到此</span
            >
            <span class="rm-subline">{{ p.remark || '' }}</span>
            <span class="mono rm-text-2">{{ formatBytes(p.sizeBytes) }}</span>
          </div>
        </div>
        <div
          class="rm-kv-grid"
          style="grid-template-columns: 1fr; background: var(--lc-surface-raised); padding: 10px; border-radius: 8px"
        >
          <div>
            预计释放独占文件空间：<b class="mono" data-testid="release-delete-exclusive-sum">{{ exclusiveSumText }}</b>
          </div>
          <div>
            当前磁盘可用：<b class="mono">{{ diskFreeText }}</b>
          </div>
          <div>
            当前运行版本保护：<b class="rm-signal-text">运行中版本已锁定不可删</b> · 台账保留策略：<b
              >永久保留并标记「包已物理删除」</b
            >
          </div>
        </div>
        <label class="rm-row" style="margin-top: 12px; cursor: pointer; color: var(--lc-text-2); font-size: 12.5px">
          <input v-model="deleteAck" type="checkbox" class="rm-checkbox" data-testid="delete-confirm-checkbox" />
          我确认永久删除以上 {{ list.length }} 个版本目录，并保留其历史部署台账（标记「包已物理删除」）
        </label>
      </div>
      <div class="rm-modal-foot">
        <span class="rm-muted" style="font-size: 11.5px"
          >路径经 realpath 严格限定在本环境 releases/ 内且非符号链接</span
        >
        <div class="rm-row">
          <button type="button" class="rm-btn" @click="emit('close')">取消</button>
          <button
            type="button"
            class="rm-btn danger-solid"
            data-testid="release-delete-confirm-btn"
            :disabled="!deleteAck || submitting || list.length === 0"
            @click="onConfirm"
          >
            {{ submitting ? '正在物理删除…' : '永久物理删除' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

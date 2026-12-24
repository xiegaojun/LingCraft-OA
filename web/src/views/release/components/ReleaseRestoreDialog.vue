<script setup lang="ts">
import { ref } from 'vue';
import { restoreReleaseDb, type ReleaseEnvKey } from '@/api/release';
import { ENV_LABELS } from '../utils';

const props = defineProps<{
  envKey: ReleaseEnvKey;
  domain: string;
  backupFile: string;
}>();

const emit = defineEmits<{
  close: [];
  started: [payload: { taskId: string; envKey: ReleaseEnvKey; title: string }];
}>();

const confirmDomain = ref('');
const submitting = ref(false);
const errorMsg = ref('');

async function onConfirm(): Promise<void> {
  if (confirmDomain.value.trim() !== props.domain || !props.domain || submitting.value) return;
  submitting.value = true;
  errorMsg.value = '';
  try {
    const { taskId } = await restoreReleaseDb({
      envKey: props.envKey,
      backupFile: props.backupFile,
      confirmDomain: confirmDomain.value.trim(),
    });
    emit('started', {
      taskId,
      envKey: props.envKey,
      title: `正在从备份恢复${ENV_LABELS[props.envKey]}数据库`,
    });
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '发起数据库恢复失败';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="rm-overlay" data-testid="restore-db-overlay" @click.self="emit('close')">
    <div class="rm-modal w560" data-testid="restore-db-dialog">
      <div class="rm-modal-head">
        <h3 class="rm-danger-text">从备份恢复数据库（高危灾难恢复）</h3>
        <button type="button" class="rm-modal-close" aria-label="关闭恢复弹窗" @click="emit('close')">✕</button>
      </div>
      <div class="rm-modal-body">
        <div class="rm-banner danger">
          <b>这不是版本切换！</b>从数据库快照恢复会抹掉备份时点之后产生的所有业务数据、审批流转与用户变更。
        </div>
        <div v-if="errorMsg" class="rm-banner danger">{{ errorMsg }}</div>
        <div class="rm-kv-grid" style="grid-template-columns: 1fr; margin-bottom: 12px">
          <div>
            备份文件：<b class="mono">{{ backupFile }}</b>
          </div>
          <div>
            目标环境域名：<b class="mono">{{ domain || '未配置' }}</b>
          </div>
        </div>
        <div class="rm-field">
          <label class="rm-field-label">请输入目标环境完整域名以确认执行（须与上方完全一致）：</label>
          <input
            v-model="confirmDomain"
            type="text"
            class="rm-input"
            style="width: 100%"
            data-testid="restore-confirm-domain-input"
            :placeholder="`请输入 ${domain}`"
          />
        </div>
      </div>
      <div class="rm-modal-foot">
        <span class="rm-muted" style="font-size: 11.5px">测试模式仅生成模拟快照并记台账，不连接业务数据库</span>
        <div class="rm-row">
          <button type="button" class="rm-btn" @click="emit('close')">取消</button>
          <button
            type="button"
            class="rm-btn danger-solid"
            data-testid="restore-confirm-btn"
            :disabled="confirmDomain.trim() !== domain || !domain || submitting"
            @click="onConfirm"
          >
            {{ submitting ? '正在发起恢复…' : '确认覆盖数据库' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { syncReleaseData, type ReleaseEnvKey, type ReleaseTaskEnvKey } from '@/api/release';
import { ENV_LABELS } from '../utils';

const props = defineProps<{
  sourceEnv: ReleaseEnvKey;
  targetEnv: ReleaseTaskEnvKey;
}>();

const emit = defineEmits<{
  close: [];
  started: [payload: { taskId: string; envKey: ReleaseTaskEnvKey; title: string; sourceEnv: ReleaseEnvKey }];
}>();

const sourceLabel = computed(() => ENV_LABELS[props.sourceEnv]);
const confirmText = ref('');
const submitting = ref(false);
const errorMsg = ref('');

const confirmMatched = computed(() => {
  const value = confirmText.value.trim();
  if (!value) return false;
  return value === sourceLabel.value || value.toLowerCase() === props.sourceEnv;
});

async function onConfirm(): Promise<void> {
  if (!confirmMatched.value || submitting.value) return;
  submitting.value = true;
  errorMsg.value = '';
  try {
    const { taskId } = await syncReleaseData({ sourceEnv: props.sourceEnv });
    emit('started', {
      taskId,
      envKey: props.targetEnv,
      title: `正在从${sourceLabel.value}同步环境数据`,
      sourceEnv: props.sourceEnv,
    });
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '发起环境数据同步失败';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="rm-overlay" data-testid="release-sync-overlay" @click.self="emit('close')">
    <div class="rm-modal w560" data-testid="release-sync-dialog">
      <div class="rm-modal-head">
        <h3 class="rm-danger-text">同步{{ sourceLabel }}数据到本机（高危覆盖操作）</h3>
        <button type="button" class="rm-modal-close" aria-label="关闭同步弹窗" @click="emit('close')">✕</button>
      </div>
      <div class="rm-modal-body">
        <div class="rm-banner danger">
          <b>这不是版本切换！</b>同步会把本机业务数据库整库替换为{{ sourceLabel }}的真实数据，并整体替换上传文件目录。
          本机原有业务数据全部丢失且不可恢复（覆盖前自动生成本机安全快照）。
        </div>
        <div v-if="errorMsg" class="rm-banner danger">{{ errorMsg }}</div>
        <div class="rm-kv-grid" style="grid-template-columns: 1fr; margin-bottom: 12px">
          <div>
            源环境：<b>{{ sourceLabel }}</b
            >（{{ sourceEnv }}）
          </div>
          <div>
            保留本机部署三表：<b class="mono">sys_deploy_server / sys_deploy_env / sys_deploy_job</b>
            （不覆盖 SSH 凭据与部署台账）
          </div>
          <div>程序版本：<b>保持不变</b>，与「推送生产」「平台版本发布」完全解耦</div>
          <div>覆盖导入期间：<b>进入维护态</b>，页面展示维护遮罩并等待健康检查恢复</div>
          <div>
            同步完成后：整库已替换，<b>需使用{{ sourceLabel }}账号重新登录</b>
          </div>
        </div>
        <div class="rm-field">
          <label class="rm-field-label">请输入源环境名称「{{ sourceLabel }}」以确认执行：</label>
          <input
            v-model="confirmText"
            type="text"
            class="rm-input"
            style="width: 100%"
            data-testid="sync-confirm-env-input"
            :placeholder="`请输入 ${sourceLabel}`"
            :disabled="submitting"
            @keyup.enter="onConfirm"
          />
        </div>
      </div>
      <div class="rm-modal-foot">
        <span class="rm-muted" style="font-size: 11.5px">执行期间请保持页面开启，维护结束后将自动跳转登录页</span>
        <div class="rm-row">
          <button type="button" class="rm-btn" :disabled="submitting" @click="emit('close')">取消</button>
          <button
            type="button"
            class="rm-btn danger-solid"
            data-testid="sync-confirm-btn"
            :disabled="!confirmMatched || submitting"
            @click="onConfirm"
          >
            {{ submitting ? '正在发起同步…' : '确认同步并覆盖本机数据' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

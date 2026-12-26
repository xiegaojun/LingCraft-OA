<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  message: string;
  taskId: string;
  progress: number;
  elapsedText: string;
  healthError: string;
}>();

const safeProgress = computed(() => Math.max(0, Math.min(100, Math.round(Number(props.progress) || 0))));
</script>

<template>
  <Teleport to="body">
    <div class="rm-maintenance-overlay" data-testid="sync-maintenance-overlay" role="alertdialog" aria-modal="true">
      <div class="rm-maintenance-card">
        <div class="rm-maintenance-spinner" aria-hidden="true"></div>
        <h3>系统维护中 · 环境数据同步</h3>
        <p class="rm-maintenance-msg" data-testid="sync-maintenance-message">
          {{ message || '环境数据同步中，系统维护中，请稍候' }}
        </p>
        <div class="rm-progress" data-testid="sync-maintenance-progress">
          <i :style="{ width: `${safeProgress}%` }"></i>
        </div>
        <div class="rm-maintenance-meta">
          <span
            >任务编号 <b class="mono">{{ taskId }}</b></span
          >
          <span class="mono">已用时 {{ elapsedText }}</span>
        </div>
        <p class="rm-maintenance-tip">
          整库覆盖导入进行中，任务轮询已暂停，正在轮询 <b class="mono">/api/health</b> 等待服务恢复；
          请保持页面开启，维护结束后将自动清除登录态并跳转登录页，<b>请用源环境账号重新登录</b>。
        </p>
        <p v-if="healthError" class="rm-maintenance-warn">健康检查暂时失败，正在自动重试：{{ healthError }}</p>
      </div>
    </div>
  </Teleport>
</template>

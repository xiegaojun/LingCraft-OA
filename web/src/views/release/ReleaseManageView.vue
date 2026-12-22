<script setup lang="ts">
import { computed } from 'vue';
import { useAuthStore } from '@/stores/auth';
import type { MenuItem } from '@/types/api';

/** 发布管理占位视图（票 #71 切片 2 接通内置菜单与权限；切片 4 按设计稿替换完整界面） */
defineProps<{
  menu?: MenuItem;
}>();

const auth = useAuthStore();
const runtimeEnv = computed(() => auth.user?.runtimeEnv ?? 'development');
const roleLabel = computed(() => {
  if (runtimeEnv.value === 'production') return '生产环境';
  if (runtimeEnv.value === 'test') return '测试环境';
  return '开发环境';
});
</script>

<template>
  <div class="release-manage-placeholder" data-testid="release-manage-view">
    <h2>发布管理</h2>
    <p data-testid="release-runtime-env">当前实例：{{ roleLabel }}（{{ runtimeEnv }}）</p>
  </div>
</template>

<style scoped>
.release-manage-placeholder {
  padding: 16px;
}
</style>

<script setup lang="ts">
import { watch } from 'vue';
import { applyThemeClass, useSettingsStore } from '@/stores/settings';

const settings = useSettingsStore();

// 全站（含登录页）按当前用户主题切换 html.dark（深色「玄岩」）/ html.light（浅色）；
// 启动时由 index.html 内联脚本按本地缓存先行设置，避免刷新闪烁。
watch(
  () => settings.theme,
  (theme) => {
    applyThemeClass(theme);
  },
  { immediate: true },
);
</script>

<template>
  <router-view />
</template>

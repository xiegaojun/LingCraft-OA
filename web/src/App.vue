<script setup lang="ts">
import { watch } from 'vue';
import { useRoute } from 'vue-router';
import { applyThemeClass, useSettingsStore } from '@/stores/settings';

const route = useRoute();
const settings = useSettingsStore();

// 控制台路由按用户主题切换 html.dark（深色「玄岩」）/ html.light（浅色）；
// 登录页在双主题切片中再跟随当前主题，这里暂保持原有浅色分屏（不挂主题类）。
watch(
  [() => route.name, () => settings.theme],
  ([name, theme]) => {
    if (!name || name === 'login') {
      document.documentElement.classList.remove('dark', 'light');
      return;
    }
    applyThemeClass(theme);
  },
  { immediate: true },
);
</script>

<template>
  <router-view />
</template>

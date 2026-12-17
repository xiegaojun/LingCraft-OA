<script setup lang="ts">
import { watch } from 'vue';
import { useRoute } from 'vue-router';

const route = useRoute();

// 全站哑光控制台主题只在登录后的控制台路由生效（html.dark），登录页右侧浅色表单保持浅色
watch(
  () => route.name,
  (name) => {
    document.documentElement.classList.toggle('dark', Boolean(name) && name !== 'login');
  },
  { immediate: true },
);
</script>

<template>
  <router-view />
</template>

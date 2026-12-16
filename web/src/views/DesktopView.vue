<script setup lang="ts">
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

const router = useRouter();
const auth = useAuthStore();

async function handleLogout(): Promise<void> {
  await auth.logout();
  await router.replace({ name: 'login' });
}
</script>

<template>
  <div class="desktop-page">
    <header class="desktop-topbar">
      <span class="desktop-brand">LingCraft-OA</span>
      <div class="desktop-user">
        <span class="desktop-user-name" data-testid="current-user">
          {{ auth.user?.name }}（{{ auth.user?.username }}）
        </span>
        <el-button type="primary" plain data-testid="logout" @click="handleLogout">退出登录</el-button>
      </div>
    </header>

    <main class="desktop-placeholder">
      <h1>桌面占位页</h1>
      <p>欢迎，{{ auth.user?.name }}。桌面图标、窗口与 Dock 将在后续版本中提供。</p>
    </main>
  </div>
</template>

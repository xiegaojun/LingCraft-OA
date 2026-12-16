<script setup lang="ts">
import { reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiError } from '@/api/http';
import { useAuthStore } from '@/stores/auth';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const form = reactive({
  username: '',
  password: '',
});
const submitting = ref(false);
const errorMessage = ref('');

async function handleSubmit(): Promise<void> {
  if (submitting.value) {
    return;
  }
  errorMessage.value = '';
  const username = form.username.trim();
  if (!username || !form.password) {
    errorMessage.value = '请输入账号和密码';
    return;
  }
  submitting.value = true;
  try {
    await auth.login(username, form.password);
    const redirect = typeof route.query.redirect === 'string' && route.query.redirect.startsWith('/') ? route.query.redirect : '/desktop';
    await router.replace(redirect);
  } catch (error) {
    errorMessage.value = error instanceof ApiError ? error.message : '登录失败，请稍后重试';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <div class="login-card">
      <h1 class="login-title">LingCraft-OA</h1>
      <p class="login-subtitle">请登录后进入桌面</p>

      <el-alert
        v-if="errorMessage"
        :title="errorMessage"
        type="error"
        :closable="false"
        show-icon
        class="login-error"
        data-testid="login-error"
      />

      <el-form label-position="top" @submit.prevent="handleSubmit">
        <el-form-item label="账号">
          <el-input
            v-model="form.username"
            placeholder="请输入账号"
            autocomplete="username"
            size="large"
            data-testid="login-username"
          />
        </el-form-item>
        <el-form-item label="密码">
          <el-input
            v-model="form.password"
            type="password"
            placeholder="请输入密码"
            autocomplete="current-password"
            show-password
            size="large"
            data-testid="login-password"
          />
        </el-form-item>
        <el-button
          type="primary"
          size="large"
          class="login-submit"
          native-type="submit"
          :loading="submitting"
          data-testid="login-submit"
        >
          登录
        </el-button>
      </el-form>
    </div>
  </div>
</template>

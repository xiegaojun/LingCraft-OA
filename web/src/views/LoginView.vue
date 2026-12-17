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
    const redirect =
      typeof route.query.redirect === 'string' && route.query.redirect.startsWith('/')
        ? route.query.redirect
        : '/desktop';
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
    <section class="login-brand">
      <svg class="login-contour" viewBox="0 0 800 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <g fill="none" stroke="#2a3342" stroke-width="1.3">
          <path d="M-40 640 C 200 560 380 720 640 620 S 900 540 900 660" />
          <path d="M-40 700 C 200 620 380 780 640 680 S 900 600 900 720" />
          <path d="M-40 760 C 200 680 380 840 640 740 S 900 660 900 780" />
          <path d="M-40 180 C 220 120 420 240 700 160 S 900 120 900 200" opacity="0.6" />
          <path d="M-40 240 C 220 180 420 300 700 220 S 900 180 900 260" opacity="0.6" />
        </g>
      </svg>

      <div class="login-brand-inner">
        <span class="login-logo" aria-hidden="true">LC</span>
        <h1 class="login-wordmark">LingCraft-OA</h1>
        <p class="login-tagline">类 Windows 桌面的低代码办公平台</p>

        <ul class="login-features">
          <li><span class="login-fi fi-amber" aria-hidden="true">📝</span> 表单设计 · 保存即生效</li>
          <li><span class="login-fi fi-emerald" aria-hidden="true">🔀</span> 流程设计 · 可视化编排</li>
          <li><span class="login-fi fi-violet" aria-hidden="true">📊</span> 数据看板 · 实时洞察</li>
        </ul>

        <div class="login-mock" aria-hidden="true">
          <div class="login-mock-bar">
            <span>请假申请 · 表单</span>
            <i>⌕</i>
          </div>
          <div class="login-mock-body">
            <div class="login-mock-row"><i style="width: 34%" /><i style="width: 62%" /></div>
            <div class="login-mock-row"><i style="width: 28%" /><i style="width: 54%" /></div>
            <div class="login-mock-btn">提交审批</div>
          </div>
        </div>
      </div>

      <p class="login-foot">© 2026 LingCraft · 企业内部系统</p>
    </section>

    <section class="login-panel">
      <div class="login-form-box">
        <h2 class="login-title">欢迎回来</h2>
        <p class="login-sub">登录后进入你的工作桌面</p>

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
            登录 →
          </el-button>
        </el-form>

        <p class="login-hint">忘记密码请联系管理员重置</p>
      </div>
    </section>
  </div>
</template>

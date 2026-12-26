<script setup lang="ts">
import { reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessageBox } from 'element-plus';
import { ApiError } from '@/api/http';
import { fetchReleaseTask } from '@/api/release';
import { useAuthStore } from '@/stores/auth';
import { clearPendingSyncNotice, readPendingSyncNotice, type PendingSyncNotice } from '@/utils/syncPending';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const form = reactive({
  username: '',
  password: '',
});
const submitting = ref(false);
const errorMessage = ref('');
const pendingSync = ref<PendingSyncNotice | null>(readPendingSyncNotice());

async function showPendingSyncResult(pending: PendingSyncNotice): Promise<void> {
  let title = '环境数据同步完成';
  let message = `已从${pending.sourceLabel}同步整库数据（任务 ${pending.taskId}）。整库已替换，请用源环境账号重新登录；请核对业务数据与上传文件。`;
  let type: 'success' | 'error' = 'success';
  try {
    const task = await fetchReleaseTask(pending.taskId, pending.envKey);
    if (task.status === 'failed') {
      title = '环境数据同步未完成';
      type = 'error';
      message = `从${pending.sourceLabel}同步数据未成功：${task.error || '请查看任务日志'}。请核对本机数据与安全快照后重试。`;
    } else {
      const hint = task.syncResult?.completionHint?.trim();
      message = `已从${pending.sourceLabel}同步整库数据（任务 ${pending.taskId}）。${
        hint || '整库已替换，请用源环境账号重新登录；请核对业务数据与上传文件。'
      }`;
    }
  } catch {
    // 重新登录的账号可能无发布管理菜单权限，无法读取任务详情时展示通用完成提示
  }
  clearPendingSyncNotice();
  void ElMessageBox.alert(message, title, {
    confirmButtonText: '我知道了',
    type,
    closeOnClickModal: false,
  }).catch(() => undefined);
}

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
    const pendingNotice = pendingSync.value;
    if (pendingNotice) pendingSync.value = null;
    await router.replace(redirect);
    if (pendingNotice) void showPendingSyncResult(pendingNotice);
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
        <g fill="none" stroke-width="1.3">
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
          v-if="pendingSync"
          :title="`整库已替换，请用源环境账号重新登录`"
          :description="`已从${pendingSync.sourceLabel}同步整库数据到本机，请使用${pendingSync.sourceLabel}账号重新登录；登录后将展示同步结果与后续操作提示。`"
          type="warning"
          :closable="false"
          show-icon
          class="login-error"
          data-testid="login-sync-relogin-banner"
        />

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
              autocomplete="off"
              size="large"
              data-testid="login-username"
            />
          </el-form-item>
          <el-form-item label="密码">
            <el-input
              v-model="form.password"
              type="password"
              placeholder="请输入密码"
              autocomplete="new-password"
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

<template>
  <div
    v-if="visible"
    class="version-update-bar"
    data-testid="version-update-bar"
    role="status"
    aria-live="polite"
    @pointerdown.stop
    @contextmenu.stop
  >
    <span class="u-icon" aria-hidden="true">
      <Refresh class="u-icon-svg" />
    </span>
    <div class="u-body">
      <div class="u-title" data-testid="version-update-text">新版本发布，请刷新</div>
      <div class="u-sub">当前页面仍是旧版本代码 · 刷新前请确认当前表单已保存</div>
    </div>
    <button type="button" class="u-refresh" data-testid="version-update-refresh-btn" @click="handleRefresh">
      刷新
    </button>
    <button
      type="button"
      class="u-dismiss"
      data-testid="version-update-dismiss-btn"
      aria-label="稍后提醒"
      title="稍后提醒"
      @click="handleDismiss"
    >
      <Close class="u-close-svg" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Close, Refresh } from '@element-plus/icons-vue';

const POLL_INTERVAL_MS = 30_000;
const DISMISS_COOLDOWN_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

// 页面加载时构建期注入的内嵌版本号；运行期间保持不变（整页刷新才会更新）
const currentReleaseId = __APP_RELEASE_ID__;
const visible = ref(false);
const latestReleaseId = ref('');

let dismissedAt = 0;
let inFlight = false;
let activeController: AbortController | null = null;
let timer: number | undefined;

async function checkVersion(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  const controller = new AbortController();
  activeController = controller;
  const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`/version.json?_t=${Date.now()}`, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return;
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    // dev server SPA fallback 返回 HTML 时必须忽略，绝不解析或弹提示
    if (!contentType.includes('application/json')) return;
    const data = (await response.json()) as { releaseId?: unknown } | null;
    if (!data || typeof data.releaseId !== 'string' || !data.releaseId.trim()) return;

    if (data.releaseId !== currentReleaseId) {
      latestReleaseId.value = data.releaseId;
      if (Date.now() - dismissedAt >= DISMISS_COOLDOWN_MS) visible.value = true;
    } else {
      visible.value = false;
    }
  } catch {
    // 发布切换或离线瞬间请求失败/中止时静默忽略，不弹错误消息
  } finally {
    window.clearTimeout(timeoutId);
    if (activeController === controller) activeController = null;
    inFlight = false;
  }
}

function onFocus(): void {
  void checkVersion();
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'visible') void checkVersion();
}

function handleRefresh(): void {
  const url = new URL(window.location.href);
  url.searchParams.set('_v', latestReleaseId.value);
  window.location.assign(url.toString());
}

function handleDismiss(): void {
  dismissedAt = Date.now();
  visible.value = false;
}

onMounted(() => {
  void checkVersion();
  timer = window.setInterval(() => void checkVersion(), POLL_INTERVAL_MS);
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onVisibilityChange);
});

onBeforeUnmount(() => {
  if (timer !== undefined) window.clearInterval(timer);
  window.removeEventListener('focus', onFocus);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  activeController?.abort();
});
</script>

<style scoped>
.version-update-bar {
  position: fixed;
  left: 50%;
  bottom: 62px;
  transform: translateX(-50%);
  z-index: 1500;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 520px;
  max-width: calc(100vw - 32px);
  padding: 10px 14px 10px 16px;
  border-radius: 9px;
  background: var(--lc-surface-raised);
  border: 1px solid var(--lc-signal);
  box-shadow: var(--lc-shadow-pop);
  user-select: none;
}

.u-icon {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--lc-signal-soft);
  color: var(--lc-signal-text);
  display: flex;
  align-items: center;
  justify-content: center;
}

.u-icon-svg {
  width: 16px;
  height: 16px;
}

.u-body {
  min-width: 0;
  flex: 1;
}

.u-title {
  font-weight: 700;
  color: var(--lc-text);
  font-size: 13.5px;
  line-height: 1.35;
}

.u-sub {
  margin-top: 2px;
  color: var(--lc-text-muted);
  font-size: 12px;
  line-height: 1.35;
  white-space: nowrap;
}

.u-refresh {
  flex-shrink: 0;
  border: 1px solid var(--lc-signal);
  border-radius: 6px;
  background: var(--lc-signal);
  color: var(--lc-ink);
  font-size: 13px;
  font-weight: 600;
  padding: 6px 16px;
  cursor: pointer;
}

.u-refresh:hover {
  opacity: 0.92;
}

.u-refresh:focus-visible,
.u-dismiss:focus-visible {
  outline: 2px solid var(--lc-signal);
  outline-offset: 2px;
}

.u-dismiss {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 6px;
  background: var(--lc-surface-raised);
  color: var(--lc-text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.u-dismiss:hover {
  background: var(--lc-signal-soft);
  color: var(--lc-text);
}

.u-close-svg {
  width: 15px;
  height: 15px;
}
</style>

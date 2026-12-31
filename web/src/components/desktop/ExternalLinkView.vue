<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { MenuItem } from '@/types/api';

/**
 * 外链菜单窗口内容：在窗口内用 iframe 嵌入目标 URL。
 * 目标站点拒绝嵌入（X-Frame-Options / CSP frame-ancestors）或加载失败/超时：
 * 回退为在浏览器新标签页打开，并在窗口内给出明确提示与手动打开入口。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

/** 外链加载超时时间：超时未触发 load 视为加载失败并回退 */
const LOAD_TIMEOUT_MS = 10_000;

type LoadStatus = 'loading' | 'loaded' | 'fallback';
type FallbackReason = 'blocked' | 'error' | 'timeout';

const target = computed(() => props.menu.target ?? '');
const status = ref<LoadStatus>('loading');
const fallbackReason = ref<FallbackReason | null>(null);
/** 重试序号：递增后重新挂载 iframe，重新尝试嵌入 */
const attempt = ref(0);
const iframeRef = ref<HTMLIFrameElement | null>(null);

let loadTimer: number | null = null;
let autoOpenAttempted = false;

const fallbackReasonText = computed(() => {
  switch (fallbackReason.value) {
    case 'blocked':
      return '目标站点拒绝在窗口内嵌入（如 X-Frame-Options / CSP 限制）';
    case 'timeout':
      return '外链加载超时';
    default:
      return '外链加载失败';
  }
});

function clearLoadTimer(): void {
  if (loadTimer !== null) {
    window.clearTimeout(loadTimer);
    loadTimer = null;
  }
}

function isSameOriginTarget(): boolean {
  try {
    return new URL(target.value).origin === window.location.origin;
  } catch {
    return false;
  }
}

function startAttempt(): void {
  clearLoadTimer();
  status.value = 'loading';
  fallbackReason.value = null;
  autoOpenAttempted = false;
  if (!target.value) {
    enterFallback('error');
    return;
  }
  loadTimer = window.setTimeout(() => {
    enterFallback('timeout');
  }, LOAD_TIMEOUT_MS);
}

/** 回退：自动尝试打开新标签页（可能被弹窗拦截，界面同时提供显式链接），并在窗口内提示 */
function enterFallback(reason: FallbackReason): void {
  if (status.value === 'fallback') {
    return;
  }
  clearLoadTimer();
  status.value = 'fallback';
  fallbackReason.value = reason;
  if (autoOpenAttempted) {
    return;
  }
  autoOpenAttempted = true;
  try {
    window.open(target.value, '_blank', 'noopener,noreferrer');
  } catch {
    // 弹窗被拦截时忽略：界面提供「在新标签页打开」链接
  }
}

function onFrameLoad(): void {
  if (status.value === 'fallback') {
    return;
  }
  clearLoadTimer();
  const frame = iframeRef.value;
  if (!frame) {
    enterFallback('error');
    return;
  }
  if (isSameOriginTarget()) {
    // 同源目标：被 X-Frame-Options / CSP 拒绝或网络失败时，浏览器展示不透明源错误页，contentDocument 不可访问
    let doc: Document | null;
    try {
      doc = frame.contentDocument;
    } catch {
      doc = null;
    }
    if (!doc || doc.location?.href === 'about:blank') {
      enterFallback('blocked');
      return;
    }
  }
  status.value = 'loaded';
}

function onFrameError(): void {
  enterFallback('error');
}

function retryEmbed(): void {
  attempt.value += 1;
  startAttempt();
}

onMounted(() => {
  startAttempt();
});

onBeforeUnmount(() => {
  clearLoadTimer();
});
</script>

<template>
  <div class="external-link-view" data-testid="external-link-view" :data-status="status" :data-target="target">
    <div v-if="status === 'loading'" class="external-loading" data-testid="external-loading">正在加载外链…</div>

    <iframe
      v-if="status !== 'fallback'"
      :key="attempt"
      ref="iframeRef"
      class="external-frame"
      :src="target"
      :title="menu.name"
      data-testid="external-iframe"
      @load="onFrameLoad"
      @error="onFrameError"
    />

    <div v-else class="external-fallback" data-testid="external-fallback">
      <div class="external-fallback-icon" aria-hidden="true">🔗</div>
      <h3 class="external-fallback-title">无法在窗口内嵌入显示该外链</h3>
      <p class="external-fallback-desc" data-testid="external-fallback-reason">
        {{ fallbackReasonText }}，已尝试在浏览器新标签页中打开。
      </p>
      <p class="external-fallback-url">{{ target }}</p>
      <div class="external-fallback-actions">
        <a
          class="external-fallback-link"
          :href="target"
          target="_blank"
          rel="noopener noreferrer"
          data-testid="external-fallback-link"
        >
          在新标签页打开
        </a>
        <el-button size="small" data-testid="external-fallback-retry" @click="retryEmbed">重试嵌入</el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.external-link-view {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  user-select: text;
}

.external-frame {
  flex: 1;
  width: 100%;
  min-height: 0;
  border: none;
  background: var(--lc-panel-surface);
}

.external-loading {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 1;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  color: var(--lc-text-2);
  background: var(--lc-surface-raised);
  border: 1px solid var(--lc-border);
  box-shadow: var(--lc-shadow-sm);
}

.external-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex: 1;
  padding: 28px 32px;
  text-align: center;
}

.external-fallback-icon {
  font-size: 34px;
  line-height: 1;
}

.external-fallback-title {
  margin: 4px 0 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--lc-text);
}

.external-fallback-desc {
  margin: 0;
  font-size: 13px;
  color: var(--lc-text-3);
}

.external-fallback-url {
  max-width: 100%;
  margin: 0;
  font-size: 12px;
  color: var(--lc-text-muted);
  word-break: break-all;
}

.external-fallback-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 10px;
}

.external-fallback-link {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 14px;
  border-radius: var(--lc-radius);
  font-size: 12px;
  font-weight: 700;
  color: var(--lc-ink);
  text-decoration: none;
  background: var(--lc-signal);
  transition: filter 0.14s ease;
}

.external-fallback-link:hover {
  filter: brightness(1.08);
  color: var(--lc-ink);
}
</style>

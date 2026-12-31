<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { CircleCheck, CopyDocument, InfoFilled, Refresh, Top, Warning } from '@element-plus/icons-vue';
import { ApiError } from '@/api/http';
import { fetchReleaseVersionInfo, type ReleaseVersionInfo } from '@/api/release';
import { useDesktopStore } from '@/stores/desktop';
import { useSettingsStore } from '@/stores/settings';
import type { DesktopSortBy, DesktopViewMode, MenuItem, ThemeMode } from '@/types/api';

/**
 * 设置页面（内置菜单 settings 窗口）：个人偏好保存到服务端用户设置（仅作用于当前用户）。
 * - 主题：深色「玄岩」（默认）/ 浅色，切换立即生效并持久化；
 * - 桌面偏好：图标排序（默认/名称/类型）与显示方式（大图标/小图标），桌面图标实际使用；
 * - 待办浮窗显示开关（供待办浮窗使用）；
 * - 快捷入口：打开个人中心窗口；
 * - 版本与更新：展示当前运行版本号/releaseId/构建时间，并检查同源 /version.json 最新版本。
 */
defineProps<{
  menu: MenuItem;
}>();

const settings = useSettingsStore();
const desktop = useDesktopStore();

const loadError = ref('');

const profileMenu = computed(() => desktop.menus.find((menu) => menu.code === 'profile'));

function showSaveError(error: unknown): void {
  ElMessage.error(error instanceof ApiError ? error.message : '保存设置失败，请稍后重试');
}

async function load(): Promise<void> {
  loadError.value = '';
  try {
    await settings.loadSettings();
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '设置加载失败，请稍后重试';
  }
}

type VersionCheckState = 'idle' | 'checking' | 'latest' | 'new' | 'error';

const VERSION_CHECK_TIMEOUT_MS = 10_000;

const versionInfo = ref<ReleaseVersionInfo | null>(null);
const versionLoadError = ref('');
const versionCheckState = ref<VersionCheckState>('idle');
const latestReleaseId = ref('');
const latestVersion = ref('');

const versionStatusTitle = computed(() => {
  switch (versionCheckState.value) {
    case 'checking':
      return '检查中…';
    case 'latest':
      return '已是最新版本';
    case 'new':
      return latestVersion.value ? `发现新版本 v${latestVersion.value}` : '发现新版本';
    case 'error':
      return '检查失败';
    default:
      return '未检查';
  }
});

function formatBuildTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

async function loadVersionInfo(): Promise<void> {
  versionLoadError.value = '';
  try {
    versionInfo.value = await fetchReleaseVersionInfo();
  } catch (error) {
    versionLoadError.value = error instanceof ApiError ? error.message : '版本信息加载失败，请稍后重试';
  }
}

async function copyReleaseId(): Promise<void> {
  const releaseId = versionInfo.value?.releaseId;
  if (!releaseId) return;
  try {
    await navigator.clipboard.writeText(releaseId);
    ElMessage.success('已复制 releaseId');
  } catch {
    ElMessage.warning('复制失败，请手动选择复制');
  }
}

async function checkLatestVersion(): Promise<void> {
  if (versionCheckState.value === 'checking') return;
  const currentReleaseId = versionInfo.value?.releaseId;
  if (!currentReleaseId) return;
  versionCheckState.value = 'checking';
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), VERSION_CHECK_TIMEOUT_MS);
  try {
    const response = await fetch(`/version.json?_t=${Date.now()}`, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`version.json 请求失败（HTTP ${response.status}）`);
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('application/json')) throw new Error('version.json 响应不是 JSON');
    const data = (await response.json()) as { releaseId?: unknown; version?: unknown } | null;
    if (!data || typeof data.releaseId !== 'string' || !data.releaseId.trim()) {
      throw new Error('version.json 缺少 releaseId');
    }
    const remoteReleaseId = data.releaseId.trim();
    if (remoteReleaseId === currentReleaseId) {
      latestReleaseId.value = '';
      latestVersion.value = '';
      versionCheckState.value = 'latest';
    } else {
      latestReleaseId.value = remoteReleaseId;
      latestVersion.value = typeof data.version === 'string' ? data.version.trim() : '';
      versionCheckState.value = 'new';
    }
  } catch {
    versionCheckState.value = 'error';
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function refreshToLatest(): void {
  if (!latestReleaseId.value) return;
  const url = new URL(window.location.href);
  url.searchParams.set('_v', latestReleaseId.value);
  window.location.assign(url.toString());
}

onMounted(() => {
  void load();
  void loadVersionInfo();
});

async function changeTheme(theme: ThemeMode): Promise<void> {
  if (settings.theme === theme) return;
  try {
    await settings.setTheme(theme);
  } catch (error) {
    showSaveError(error);
  }
}

async function changeSortBy(value: unknown): Promise<void> {
  if (value !== 'default' && value !== 'custom' && value !== 'name' && value !== 'type') return;
  if (settings.desktopPrefs.sortBy === value) return;
  try {
    await settings.updateDesktopPrefs({ sortBy: value as DesktopSortBy });
  } catch (error) {
    showSaveError(error);
  }
}

async function changeViewMode(value: unknown): Promise<void> {
  if (value !== 'large' && value !== 'small') return;
  if (settings.desktopPrefs.viewMode === value) return;
  try {
    await settings.updateDesktopPrefs({ viewMode: value as DesktopViewMode });
  } catch (error) {
    showSaveError(error);
  }
}

async function changeTodoWidget(value: unknown): Promise<void> {
  const enabled = Boolean(value);
  if (settings.todoWidgetEnabled === enabled) return;
  try {
    await settings.setTodoWidgetEnabled(enabled);
  } catch (error) {
    showSaveError(error);
  }
}

function openProfile(): void {
  const menu = profileMenu.value;
  if (!menu) {
    ElMessage.warning('当前账号没有「个人中心」菜单权限');
    return;
  }
  desktop.openMenu(menu.id);
}
</script>

<template>
  <div class="settings-page" data-testid="settings-page">
    <header class="settings-header">
      <h2 class="settings-title">设置</h2>
      <p class="settings-sub">个人偏好保存到当前账号，换设备登录后自动同步</p>
    </header>

    <div v-if="loadError" class="manage-error settings-load-error" data-testid="settings-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" data-testid="settings-retry" @click="load">重新加载</el-button>
    </div>

    <section class="settings-card">
      <div class="settings-card-head">
        <h3 class="settings-section-title">主题</h3>
        <p class="settings-desc">深色「玄岩」为默认主题；切换后立即生效并保存到当前账号。</p>
      </div>
      <div class="settings-theme-options" role="group" aria-label="主题">
        <button
          type="button"
          class="settings-theme-option"
          :class="{ 'is-active': settings.theme === 'dark' }"
          :aria-pressed="settings.theme === 'dark'"
          data-testid="settings-theme-dark"
          @click="changeTheme('dark')"
        >
          <span class="settings-theme-swatch settings-swatch-dark" aria-hidden="true" />
          <span class="settings-theme-text">
            <strong>深色</strong>
            <small>玄岩 · 哑光控制台</small>
          </span>
        </button>
        <button
          type="button"
          class="settings-theme-option"
          :class="{ 'is-active': settings.theme === 'light' }"
          :aria-pressed="settings.theme === 'light'"
          data-testid="settings-theme-light"
          @click="changeTheme('light')"
        >
          <span class="settings-theme-swatch settings-swatch-light" aria-hidden="true" />
          <span class="settings-theme-text">
            <strong>浅色</strong>
            <small>明亮 · 哑光描边</small>
          </span>
        </button>
      </div>
    </section>

    <section class="settings-card">
      <div class="settings-card-head">
        <h3 class="settings-section-title">桌面偏好</h3>
        <p class="settings-desc">桌面图标的排序方式与显示方式，修改后桌面立即生效。</p>
      </div>
      <div class="settings-row">
        <div class="settings-row-label">
          <span class="settings-row-title">图标排序</span>
          <small class="settings-row-hint">默认按菜单排序值排列，也可按名称或内容类型排列</small>
        </div>
        <el-select
          class="settings-select"
          :model-value="settings.desktopPrefs.sortBy"
          :data-value="settings.desktopPrefs.sortBy"
          aria-label="图标排序"
          data-testid="settings-sort-by"
          @change="changeSortBy"
        >
          <el-option label="默认排序" value="default" />
          <el-option label="手动排序（自定义）" value="custom" />
          <el-option label="按名称" value="name" />
          <el-option label="按内容类型" value="type" />
        </el-select>
      </div>
      <div class="settings-row">
        <div class="settings-row-label">
          <span class="settings-row-title">显示方式</span>
          <small class="settings-row-hint">大图标或小图标显示桌面图标</small>
        </div>
        <el-select
          class="settings-select"
          :model-value="settings.desktopPrefs.viewMode"
          :data-value="settings.desktopPrefs.viewMode"
          aria-label="显示方式"
          data-testid="settings-view-mode"
          @change="changeViewMode"
        >
          <el-option label="大图标" value="large" />
          <el-option label="小图标" value="small" />
        </el-select>
      </div>
    </section>

    <section class="settings-card">
      <div class="settings-card-head">
        <h3 class="settings-section-title">待办浮窗</h3>
        <p class="settings-desc">控制桌面是否显示待办浮窗入口；关闭后仍可在工作台处理待办。</p>
      </div>
      <div class="settings-row">
        <div class="settings-row-label">
          <span class="settings-row-title">显示待办浮窗</span>
          <small class="settings-row-hint">桌面右上角常驻待办入口</small>
        </div>
        <el-switch
          :model-value="settings.todoWidgetEnabled"
          aria-label="显示待办浮窗"
          data-testid="settings-todo-widget"
          @change="changeTodoWidget"
        />
      </div>
    </section>

    <section class="settings-card">
      <div class="settings-card-head">
        <h3 class="settings-section-title">快捷入口</h3>
        <p class="settings-desc">快速打开常用系统菜单窗口。</p>
      </div>
      <div class="settings-row">
        <div class="settings-row-label">
          <span class="settings-row-title">个人中心</span>
          <small class="settings-row-hint">查看/修改本人资料与登录密码</small>
        </div>
        <el-button type="primary" :disabled="!profileMenu" data-testid="settings-open-profile" @click="openProfile">
          打开个人中心
        </el-button>
      </div>
    </section>

    <section class="settings-card" data-testid="settings-version-card">
      <div class="settings-card-head">
        <h3 class="settings-section-title">版本与更新</h3>
        <p class="settings-desc">查看当前平台版本与构建信息</p>
      </div>

      <div v-if="versionLoadError" class="settings-version-load-error" data-testid="settings-version-load-error">
        <span>版本信息加载失败：{{ versionLoadError }}</span>
        <el-button size="small" data-testid="settings-version-load-retry" @click="loadVersionInfo">重新加载</el-button>
      </div>
      <div v-else class="settings-version-meta" data-testid="settings-version-meta">
        <span class="settings-version-number" data-testid="settings-version-number">
          v{{ versionInfo?.version || '—' }}
        </span>
        <span class="settings-version-divider" aria-hidden="true" />
        <div class="settings-version-lines">
          <div class="settings-version-line">
            <span class="k">releaseId</span>
            <span class="v" data-testid="settings-version-release-id" :title="versionInfo?.releaseId || undefined">
              {{ versionInfo?.releaseId || '—' }}
            </span>
            <button
              type="button"
              class="settings-version-copy"
              data-testid="settings-version-copy"
              aria-label="复制 releaseId"
              title="复制 releaseId"
              :disabled="!versionInfo?.releaseId"
              @click="copyReleaseId"
            >
              <CopyDocument />
            </button>
            <span class="settings-version-note">不可变唯一标识</span>
          </div>
          <div class="settings-version-line">
            <span class="k">构建时间</span>
            <span class="v" data-testid="settings-version-build-time" :title="versionInfo?.buildTime || undefined">
              {{ formatBuildTime(versionInfo?.buildTime ?? null) }}
            </span>
          </div>
        </div>
      </div>

      <div class="settings-row">
        <div class="settings-row-label">
          <span class="settings-row-title">检查最新版本</span>
          <small class="settings-row-hint">
            请求同源 /version.json 比对 releaseId（版本号允许重复，不以版本号字符串判新旧）
          </small>
        </div>
        <el-button
          type="primary"
          class="settings-version-check-btn"
          data-testid="settings-version-check"
          :loading="versionCheckState === 'checking'"
          :disabled="!versionInfo"
          @click="checkLatestVersion"
        >
          <el-icon v-if="versionCheckState !== 'checking'"><Refresh /></el-icon>
          <span>{{ versionCheckState === 'checking' ? '检查中…' : '检查最新版本' }}</span>
        </el-button>
      </div>

      <div
        class="settings-version-status"
        :class="`is-${versionCheckState}`"
        :data-state="versionCheckState"
        data-testid="settings-version-status"
        role="status"
        aria-live="polite"
      >
        <span class="settings-version-status-icon" aria-hidden="true">
          <span v-if="versionCheckState === 'checking'" class="settings-version-spinner" />
          <el-icon v-else-if="versionCheckState === 'latest'"><CircleCheck /></el-icon>
          <el-icon v-else-if="versionCheckState === 'new'"><Top /></el-icon>
          <el-icon v-else-if="versionCheckState === 'error'"><Warning /></el-icon>
          <el-icon v-else><InfoFilled /></el-icon>
        </span>
        <div class="settings-version-status-body">
          <span class="settings-version-status-title" data-testid="settings-version-status-title">
            {{ versionStatusTitle }}
          </span>
          <span class="settings-version-status-detail" data-testid="settings-version-status-detail">
            <template v-if="versionCheckState === 'idle'">
              点击「检查最新版本」请求同源 <code>/version.json</code> 并比对 releaseId
            </template>
            <template v-else-if="versionCheckState === 'checking'">
              正在请求同源 <code>/version.json</code>（携带时间戳参数防缓存），随后比对当前运行 releaseId
            </template>
            <template v-else-if="versionCheckState === 'latest'">
              线上 version.json 与当前运行 releaseId 一致（<code>{{ versionInfo?.releaseId }}</code
              >）· 无需刷新
            </template>
            <template v-else-if="versionCheckState === 'new'">
              线上 releaseId <code>{{ latestReleaseId }}</code> · 当前页面仍运行旧代码，刷新后加载{{
                latestVersion ? ` v${latestVersion}` : '新版本'
              }}
            </template>
            <template v-else>
              无法读取同源 <code>/version.json</code>（请求失败、非 JSON 响应或超时）· 不影响当前运行版本继续使用
            </template>
          </span>
        </div>
        <div class="settings-version-status-side">
          <span v-if="versionCheckState === 'idle'" class="settings-version-status-time">未请求</span>
          <span v-else-if="versionCheckState === 'checking'" class="settings-version-status-time">比对 releaseId</span>
          <span v-else-if="versionCheckState === 'latest'" class="settings-version-status-time">刚刚检查</span>
          <el-button
            v-else-if="versionCheckState === 'new'"
            size="small"
            data-testid="settings-version-refresh"
            @click="refreshToLatest"
          >
            <el-icon><Refresh /></el-icon>
            <span>立即刷新</span>
          </el-button>
          <el-button v-else size="small" data-testid="settings-version-retry" @click="checkLatestVersion">
            <el-icon><Refresh /></el-icon>
            <span>重试</span>
          </el-button>
        </div>
      </div>
    </section>
  </div>
</template>

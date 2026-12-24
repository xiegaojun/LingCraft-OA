<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { ApiError } from '@/api/http';
import { useDesktopStore } from '@/stores/desktop';
import { useSettingsStore } from '@/stores/settings';
import type { DesktopSortBy, DesktopViewMode, MenuItem, ThemeMode } from '@/types/api';

/**
 * 设置页面（内置菜单 settings 窗口）：个人偏好保存到服务端用户设置（仅作用于当前用户）。
 * - 主题：深色「玄岩」（默认）/ 浅色，切换立即生效并持久化；
 * - 桌面偏好：图标排序（默认/名称/类型）与显示方式（大图标/小图标），桌面图标实际使用；
 * - 待办浮窗显示开关（供待办浮窗使用）；
 * - 快捷入口：打开个人中心窗口。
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

onMounted(() => {
  void load();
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
  </div>
</template>

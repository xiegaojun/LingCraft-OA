<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  fetchReleaseContext,
  fetchReleaseOverview,
  fetchReleaseServers,
  fetchReleaseTask,
  type ReleaseContext,
  type ReleaseEnvKey,
  type ReleaseOverview,
  type ReleaseServerDto,
  type ReleaseTask,
  type ReleaseTaskEnvKey,
  type ReleaseVersionItem,
} from '@/api/release';
import { fetchHealth } from '@/api/health';
import { ApiError } from '@/api/http';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import { writePendingSyncNotice } from '@/utils/syncPending';
import type { MenuItem } from '@/types/api';
import ReleaseEnvPanel from './components/ReleaseEnvPanel.vue';
import ReleaseSslPanel from './components/ReleaseSslPanel.vue';
import ReleasePublishDialog from './components/ReleasePublishDialog.vue';
import ReleasePushProdDialog from './components/ReleasePushProdDialog.vue';
import ReleaseSwitchDialog from './components/ReleaseSwitchDialog.vue';
import ReleaseDeleteDialog from './components/ReleaseDeleteDialog.vue';
import ReleaseDetailDrawer from './components/ReleaseDetailDrawer.vue';
import ReleaseRestoreDialog from './components/ReleaseRestoreDialog.vue';
import ReleaseSyncDialog from './components/ReleaseSyncDialog.vue';
import ReleaseMaintenanceOverlay from './components/ReleaseMaintenanceOverlay.vue';
import ReleaseTaskView from './components/ReleaseTaskView.vue';
import { ENV_LABELS, latestDeployAttemptFailed, versionString } from './utils';
import './release.css';

const props = defineProps<{
  menu?: MenuItem;
}>();

const router = useRouter();
const auth = useAuthStore();
const desktop = useDesktopStore();

const menuId = computed(() => props.menu?.id ?? desktop.menus.find((m) => m.code === 'release-manage')?.id ?? 0);
const context = ref<ReleaseContext | null>(null);
const servers = ref<ReleaseServerDto[]>([]);

const runtimeEnv = computed(() => context.value?.runtimeEnv ?? auth.user?.runtimeEnv ?? 'development');
const isDev = computed(() => runtimeEnv.value === 'development');
const localEnvKey = computed<ReleaseEnvKey>(() => (runtimeEnv.value === 'production' ? 'prod' : 'test'));

const canPublish = computed(() => menuId.value > 0 && isDev.value && auth.hasMenuButton(menuId.value, 'publish'));
const canPushToProd = computed(
  () => menuId.value > 0 && runtimeEnv.value === 'test' && auth.hasMenuButton(menuId.value, 'publish'),
);
const canSwitch = computed(() => menuId.value > 0 && auth.hasMenuButton(menuId.value, 'switchVersion'));
const prodEnvSummary = computed(() => context.value?.envs.find((e) => e.envKey === 'prod') ?? null);
const canDelete = computed(() => menuId.value > 0 && auth.hasMenuButton(menuId.value, 'deleteVersion'));
const canManageSsl = computed(() => menuId.value > 0 && auth.hasMenuButton(menuId.value, 'manageSsl'));
const canConfigServer = computed(
  () => menuId.value > 0 && isDev.value && auth.hasMenuButton(menuId.value, 'configServer'),
);
// 同步按钮：固定按钮权限 syncData + 前端口径环境角色限制（admin 不豁免角色；生产环境不展示）
const canSyncData = computed(() => menuId.value > 0 && auth.hasMenuButton(menuId.value, 'syncData'));
const canSyncTest = computed(() => canSyncData.value && runtimeEnv.value === 'development');
const canSyncProd = computed(
  () => canSyncData.value && (runtimeEnv.value === 'development' || runtimeEnv.value === 'test'),
);
const syncTargetEnv = computed<ReleaseTaskEnvKey>(() => (runtimeEnv.value === 'test' ? 'test' : 'dev'));

const rolePillText = computed(() => {
  if (runtimeEnv.value === 'production') return '当前实例：生产环境 · production';
  if (runtimeEnv.value === 'test') return '当前实例：测试环境 · test';
  return '当前实例：开发环境 · development';
});

const tabs = computed<Array<{ key: string; label: string }>>(() =>
  isDev.value
    ? [
        { key: 'test', label: '测试环境' },
        { key: 'prod', label: '生产环境' },
        { key: 'server', label: '服务器与证书' },
      ]
    : [
        { key: 'local', label: `本机版本（${ENV_LABELS[localEnvKey.value]}）` },
        { key: 'ssl', label: 'SSL 证书配置' },
      ],
);

const activeTab = ref<string>('');
const serverEnv = ref<ReleaseEnvKey>('prod');

watch(
  tabs,
  (list) => {
    if (!list.some((t) => t.key === activeTab.value)) activeTab.value = list[0].key;
  },
  { immediate: true },
);

const isServerOrSslTab = computed(() => activeTab.value === 'server' || activeTab.value === 'ssl');
const viewEnvKey = computed<ReleaseEnvKey>(() => {
  if (activeTab.value === 'prod') return 'prod';
  if (activeTab.value === 'server') return serverEnv.value;
  if (isDev.value) return 'test';
  return localEnvKey.value;
});

const overviewByEnv = ref<Partial<Record<ReleaseEnvKey, ReleaseOverview>>>({});
const overviewLoading = ref(false);
const loadError = ref('');
const currentOverview = computed(() => overviewByEnv.value[viewEnvKey.value] ?? null);
const currentEnvSummary = computed(() => context.value?.envs.find((e) => e.envKey === viewEnvKey.value));
/** 标题旁「当前版本」胶囊：跟随当前查看环境的当前运行版本号，无版本号回退 releaseId，缺失显示 — */
const headingVersionText = computed(() => {
  const overview = currentOverview.value;
  if (!overview) return '—';
  const current = overview.versions.find((v) => v.isCurrent) ?? null;
  const version = versionString(current);
  if (version) return `v${version}`;
  return overview.currentReleaseId ?? current?.id ?? '—';
});

async function loadContextAndServers(): Promise<void> {
  try {
    const ctx = await fetchReleaseContext();
    context.value = ctx;
    // GET /release/servers 仅 development 角色且持有 configServer 按钮权限可用；其余角色/权限绝不发起请求（避免 403 toast）
    if (ctx.runtimeEnv === 'development' && menuId.value > 0 && auth.hasMenuButton(menuId.value, 'configServer')) {
      servers.value = await fetchReleaseServers();
    } else {
      servers.value = [];
    }
  } catch (err) {
    // context/servers 失败不覆盖 overview 区域错误；仅提示一次
    if (err instanceof Error && !loadError.value) ElMessage.error(err.message);
  }
}

let overviewSeq = 0;
async function loadOverview(envKey: ReleaseEnvKey, silent = false): Promise<void> {
  const seq = ++overviewSeq;
  if (!overviewByEnv.value[envKey]) overviewLoading.value = true;
  if (!silent) loadError.value = '';
  try {
    const data = await fetchReleaseOverview(envKey);
    overviewByEnv.value = { ...overviewByEnv.value, [envKey]: data };
    if (envKey === viewEnvKey.value) loadError.value = '';
  } catch (err) {
    if (seq === overviewSeq || envKey === viewEnvKey.value) {
      loadError.value = err instanceof Error ? err.message : '读取版本概览失败';
    }
  } finally {
    if (seq === overviewSeq) overviewLoading.value = false;
  }
}

watch(
  [viewEnvKey, isServerOrSslTab, isDev],
  ([envKey, serverTab]) => {
    void loadOverview(envKey);
    if (serverTab) void loadContextAndServers();
  },
  { immediate: true },
);

onMounted(() => {
  void loadContextAndServers();
});

// ---------- 弹窗状态 ----------
type ModalKind = 'publish' | 'pushProd' | 'switch' | 'delete' | 'task' | 'detail' | 'restore' | 'sync' | null;
const activeModal = ref<ModalKind>(null);
const publishInitialMode = ref<'new' | 'existing'>('new');
const switchTarget = ref<ReleaseVersionItem | null>(null);
const deleteIds = ref<string[]>([]);
const detailRow = ref<ReleaseVersionItem | null>(null);
const restoreFile = ref('');
const syncSourceEnv = ref<ReleaseEnvKey>('test');

function openSync(sourceEnv: ReleaseEnvKey): void {
  syncSourceEnv.value = sourceEnv;
  activeModal.value = 'sync';
}

function openPublish(mode: 'new' | 'existing'): void {
  publishInitialMode.value = mode;
  activeModal.value = 'publish';
}

function openPushProd(): void {
  activeModal.value = 'pushProd';
}

function openSwitch(target?: ReleaseVersionItem): void {
  const row = target ?? currentOverview.value?.versions.find((v) => !v.isCurrent && !v.packageDeleted);
  if (!row) {
    ElMessage.info('当前暂无可切换的留存版本包');
    return;
  }
  switchTarget.value = row;
  activeModal.value = 'switch';
}

function openDelete(ids: string[]): void {
  if (!ids.length) return;
  deleteIds.value = ids;
  activeModal.value = 'delete';
}

function openDetail(row: ReleaseVersionItem): void {
  detailRow.value = row;
  activeModal.value = 'detail';
}

function onRestoreOpen(file: string): void {
  restoreFile.value = file;
  activeModal.value = 'restore';
}

// ---------- 统一任务轮询器（弹窗收起后继续轮询） ----------
interface ActiveTaskMeta {
  taskId: string;
  envKey: ReleaseTaskEnvKey;
  title: string;
  sourceEnv?: ReleaseEnvKey;
}

interface SyncMaintenanceState {
  message: string;
  taskId: string;
  progress: number;
}

const activeTaskMeta = ref<ActiveTaskMeta | null>(null);
const taskData = ref<ReleaseTask | null>(null);
const taskError = ref('');
const notifyOnTerminal = ref(true);
const taskStartMs = ref(Date.now());
const nowMs = ref(Date.now());
const maintenanceState = ref<SyncMaintenanceState | null>(null);
const maintenanceHealthError = ref('');
let pollTimer: number | undefined;
let clockTimer: number | undefined;
let healthTimer: number | undefined;
let pollingInFlight = false;
let healthInFlight = false;
let healthEpoch = 0;
let maintenanceActive = false;

const taskIsTerminal = computed(() => taskData.value?.status === 'success' || taskData.value?.status === 'failed');
const taskStripVisible = computed(
  () => Boolean(activeTaskMeta.value) && !taskIsTerminal.value && activeModal.value !== 'task',
);
const taskStripText = computed(() => {
  const p = taskData.value?.progress ?? 0;
  return `有任务正在执行中（进度 ${p}%）· ${activeTaskMeta.value?.title || '部署任务'} · 点击查看进度`;
});
const taskElapsedText = computed(() => {
  void nowMs.value;
  const sec = Math.max(0, Math.floor((Date.now() - taskStartMs.value) / 1000));
  const h = String(Math.floor(sec / 3600)).padStart(2, '0');
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
});

function startClock(): void {
  if (clockTimer !== undefined) return;
  nowMs.value = Date.now();
  clockTimer = window.setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
}

function stopHealthPolling(): void {
  healthEpoch += 1;
  healthInFlight = false;
  if (healthTimer !== undefined) {
    window.clearInterval(healthTimer);
    healthTimer = undefined;
  }
}

function stopTimers(): void {
  if (pollTimer !== undefined) {
    window.clearInterval(pollTimer);
    pollTimer = undefined;
  }
  if (clockTimer !== undefined) {
    window.clearInterval(clockTimer);
    clockTimer = undefined;
  }
  stopHealthPolling();
}

function maintenanceFromError(err: unknown): { message?: string; taskId?: string | null } | null {
  if (!(err instanceof ApiError) || err.status !== 503) return null;
  const payload = err.data && typeof err.data === 'object' ? (err.data as { maintenance?: unknown }) : null;
  const raw = payload?.maintenance;
  if (!raw || typeof raw !== 'object') return null;
  const info = raw as { active?: unknown; message?: unknown; taskId?: unknown };
  if (info.active === false) return null;
  return {
    message: typeof info.message === 'string' ? info.message : undefined,
    taskId: typeof info.taskId === 'string' ? info.taskId : null,
  };
}

/** 同步完成/维护结束：落盘待展示结果标记 → 清除本地登录态 → 强制回登录页重新登录 */
function forceReloginAfterSync(meta: ActiveTaskMeta): void {
  const sourceEnv: ReleaseEnvKey = meta.sourceEnv ?? 'test';
  writePendingSyncNotice({
    taskId: meta.taskId,
    envKey: meta.envKey,
    sourceEnv,
    sourceLabel: ENV_LABELS[sourceEnv],
    createdAt: Date.now(),
  });
  stopTimers();
  maintenanceActive = false;
  maintenanceState.value = null;
  maintenanceHealthError.value = '';
  activeTaskMeta.value = null;
  taskData.value = null;
  activeModal.value = null;
  auth.clearAuth();
  void router.replace({ name: 'login', query: { reason: 'sync' } });
}

async function pollHealthOnce(meta: ActiveTaskMeta, epoch: number): Promise<void> {
  if (healthInFlight || epoch !== healthEpoch) return;
  healthInFlight = true;
  try {
    const health = await fetchHealth();
    if (epoch !== healthEpoch) return;
    maintenanceHealthError.value = '';
    if (health.status === 'maintenance') {
      const nextMessage = health.maintenance?.message?.trim();
      if (nextMessage && maintenanceState.value) {
        maintenanceState.value = { ...maintenanceState.value, message: nextMessage };
      }
      return;
    }
    stopHealthPolling();
    maintenanceActive = false;
    forceReloginAfterSync(meta);
  } catch (err) {
    if (epoch !== healthEpoch) return;
    maintenanceHealthError.value = err instanceof Error ? err.message : '健康检查请求失败';
  } finally {
    if (epoch === healthEpoch) healthInFlight = false;
  }
}

function startHealthPolling(meta: ActiveTaskMeta): void {
  stopHealthPolling();
  const epoch = healthEpoch;
  void pollHealthOnce(meta, epoch);
  healthTimer = window.setInterval(() => void pollHealthOnce(meta, epoch), 1000);
}

/** 任务轮询收到 503（维护闸门）或健康检查为 maintenance 时：停止任务轮询、切健康轮询并展示全局遮罩 */
function beginMaintenanceMode(meta: ActiveTaskMeta, info: { message?: string; taskId?: string | null } | null): void {
  if (maintenanceActive) return;
  maintenanceActive = true;
  stopTimers();
  maintenanceState.value = {
    message: info?.message || '环境数据同步中，系统维护中，请稍候',
    taskId: info?.taskId || meta.taskId,
    progress: taskData.value?.progress ?? 0,
  };
  maintenanceHealthError.value = '';
  taskError.value = '';
  startClock();
  startHealthPolling(meta);
}

async function pollTaskOnce(): Promise<void> {
  const meta = activeTaskMeta.value;
  if (!meta || pollingInFlight || maintenanceActive) return;
  pollingInFlight = true;
  try {
    const task = await fetchReleaseTask(meta.taskId, meta.envKey);
    if (activeTaskMeta.value?.taskId !== meta.taskId) return;
    taskData.value = task;
    taskError.value = '';
    if (task.status === 'success' || task.status === 'failed') {
      stopTimers();
      if (task.action === 'sync' && task.status === 'success' && task.syncResult?.reloginRequired !== false) {
        forceReloginAfterSync(meta);
        return;
      }
      const envForOverview: ReleaseEnvKey = meta.envKey === 'dev' ? viewEnvKey.value : meta.envKey;
      // 测试角色不可读生产概览：推送结束后刷新本机（测试）概览即可
      if (isDev.value || envForOverview === localEnvKey.value) {
        void loadOverview(envForOverview, true);
      } else {
        void loadOverview(viewEnvKey.value, true);
      }
      if (task.action !== 'sync') void loadContextAndServers();
      if (notifyOnTerminal.value) {
        if (task.status === 'success') {
          const msg =
            task.action === 'switch'
              ? '版本切换成功'
              : task.action === 'publish'
                ? '版本发布完成'
                : task.action === 'promote'
                  ? runtimeEnv.value === 'test'
                    ? '版本已推送到生产环境并切换完成'
                    : '跨机转推版本已部署完成'
                  : task.action === 'bootstrap'
                    ? '服务器环境初始化已完成'
                    : task.action === 'sync'
                      ? '环境数据同步已完成'
                      : '数据库恢复任务已完成';
          ElMessage.success(msg);
        } else {
          ElMessage.error(
            task.action === 'sync'
              ? `环境数据同步失败：${task.error || '请查看任务日志'}`
              : `任务失败：${task.error || '请查看任务日志'}`,
          );
        }
      }
    }
  } catch (err) {
    if (activeTaskMeta.value?.taskId !== meta.taskId) return;
    if (err instanceof ApiError && err.status === 503) {
      beginMaintenanceMode(meta, maintenanceFromError(err));
      return;
    }
    taskError.value = err instanceof Error ? err.message : '读取任务进度失败';
    if (err instanceof ApiError && (err.status === 400 || err.status === 403 || err.status === 404)) {
      stopTimers();
    }
  } finally {
    pollingInFlight = false;
  }
}

function beginTask(meta: ActiveTaskMeta, options: { notify: boolean }): void {
  stopTimers();
  activeTaskMeta.value = meta;
  taskData.value = null;
  taskError.value = '';
  notifyOnTerminal.value = options.notify;
  taskStartMs.value = Date.now();
  startClock();
  void pollTaskOnce();
  pollTimer = window.setInterval(() => void pollTaskOnce(), 1800);
  activeModal.value = 'task';
}

function onTaskStarted(payload: {
  taskId: string;
  envKey: ReleaseTaskEnvKey;
  title: string;
  sourceEnv?: ReleaseEnvKey;
}): void {
  beginTask(payload, { notify: true });
}

function onTaskClose(): void {
  activeModal.value = null;
  stopTimers();
  activeTaskMeta.value = null;
  void loadOverview(viewEnvKey.value, true);
}

function openLedgerTask(taskId: string): void {
  if (activeTaskMeta.value && !taskIsTerminal.value) {
    ElMessage.warning('当前有正在执行的任务，请完成后再查看历史任务日志');
    return;
  }
  // 先切回该环境以符合本机角色范围（开发角色传 envKey 可读对应环境）
  const envKey = viewEnvKey.value;
  beginTask({ taskId, envKey, title: `任务执行详情（${taskId}）` }, { notify: false });
}

onUnmounted(() => {
  stopTimers();
});
</script>

<template>
  <div class="release-manage-view" data-testid="release-manage-view">
    <div class="rm-topbar">
      <div class="rm-heading">
        <div>
          <div class="ver-title-wrap">
            <h2>发布管理</h2>
            <span class="ver-top-pill" data-testid="release-top-version-pill" title="当前运行版本号">
              <span class="ver-top-key">当前版本</span>
              <span class="ver-top-val" data-testid="release-top-version-value">{{ headingVersionText }}</span>
            </span>
          </div>
          <div class="rm-sub">平台代码版本发布 · 版本切换与回退 · SSL 证书运维（不覆盖业务数据库）</div>
        </div>
        <div class="rm-heading-actions">
          <span class="rm-role-pill" data-testid="release-runtime-env">
            <i class="rm-dot" :class="{ amber: !isDev }"></i>{{ rolePillText }}
          </span>
          <button
            v-if="canSyncTest"
            type="button"
            class="rm-btn"
            data-testid="release-sync-test-btn"
            title="从测试环境整库覆盖同步到本机（高危）"
            @click="openSync('test')"
          >
            同步测试环境数据
          </button>
          <button
            v-if="canSyncProd"
            type="button"
            class="rm-btn danger-plain"
            data-testid="release-sync-prod-btn"
            title="从生产环境整库覆盖同步到本机（高危）"
            @click="openSync('prod')"
          >
            同步生产环境数据
          </button>
        </div>
      </div>
      <div class="rm-tabs" role="tablist" aria-label="发布管理页签">
        <button
          v-for="t in tabs"
          :key="t.key"
          type="button"
          role="tab"
          class="rm-tab"
          :class="{ active: activeTab === t.key }"
          :aria-selected="activeTab === t.key"
          :data-testid="`release-tab-${t.key}`"
          @click="activeTab = t.key"
        >
          {{ t.label }}
          <span v-if="t.key !== 'server' && t.key !== 'ssl'" class="rm-tab-count">
            {{
              (t.key === 'test' ? overviewByEnv.test?.versions.length : undefined) ??
              (t.key === 'prod' ? overviewByEnv.prod?.versions.length : undefined) ??
              (t.key === 'local' ? overviewByEnv[localEnvKey]?.versions.length : undefined) ??
              ''
            }}
          </span>
        </button>
      </div>
    </div>

    <button
      v-if="taskStripVisible"
      type="button"
      class="rm-task-strip"
      data-testid="release-active-task-strip"
      @click="activeModal = 'task'"
    >
      <span>{{ taskStripText }}</span>
      <span class="rm-signal-text">查看进度 →</span>
    </button>

    <div class="rm-content">
      <div v-if="loadError" class="rm-banner danger" data-testid="release-load-error">
        <span class="rm-banner-icon">!</span>
        <span style="flex: 1">读取版本数据失败：{{ loadError }}</span>
        <button type="button" class="rm-btn sm" @click="loadOverview(viewEnvKey)">重试</button>
      </div>

      <ReleaseEnvPanel
        v-if="!isServerOrSslTab"
        :env-key="viewEnvKey"
        :is-dev="isDev"
        :overview="currentOverview"
        :loading="overviewLoading"
        :can-publish="canPublish"
        :can-switch="canSwitch"
        :can-delete="canDelete"
        :can-push-to-prod="canPushToProd"
        @refresh="loadOverview(viewEnvKey)"
        @open-publish="openPublish"
        @open-push-prod="openPushProd"
        @open-switch="openSwitch"
        @open-delete="openDelete"
        @open-detail="openDetail"
      />

      <ReleaseSslPanel
        v-else
        :env-key="viewEnvKey"
        :ssl-only="activeTab === 'ssl'"
        :overview="currentOverview"
        :env-summary="currentEnvSummary"
        :servers="servers"
        :can-manage-ssl="canManageSsl"
        :can-config-server="canConfigServer"
        :is-dev="isDev"
        @switch-env="(k) => (serverEnv = k)"
        @refresh="
          () => {
            void loadOverview(viewEnvKey, true);
            void loadContextAndServers();
          }
        "
        @open-restore="onRestoreOpen"
        @task-started="onTaskStarted"
      />
    </div>

    <ReleasePublishDialog
      v-if="activeModal === 'publish'"
      :initial-mode="publishInitialMode"
      :default-target="viewEnvKey"
      :default-version="context?.defaultVersion ?? ''"
      :envs="context?.envs ?? []"
      :can-publish="canPublish"
      @close="activeModal = null"
      @started="onTaskStarted"
    />

    <ReleasePushProdDialog
      v-if="activeModal === 'pushProd'"
      :overview="currentOverview"
      :prod-env="prodEnvSummary"
      @close="activeModal = null"
      @started="onTaskStarted"
    />

    <ReleaseSwitchDialog
      v-if="activeModal === 'switch' && switchTarget"
      :env-key="viewEnvKey"
      :env-label="ENV_LABELS[viewEnvKey]"
      :overview="currentOverview"
      :target="switchTarget"
      :target-had-failure="latestDeployAttemptFailed(currentOverview?.events ?? [], switchTarget.id)"
      @close="activeModal = null"
      @started="onTaskStarted"
    />

    <ReleaseDeleteDialog
      v-if="activeModal === 'delete'"
      :env-key="viewEnvKey"
      :env-label="ENV_LABELS[viewEnvKey]"
      :overview="currentOverview"
      :release-ids="deleteIds"
      @close="activeModal = null"
      @done="
        () => {
          activeModal = null;
          void loadOverview(viewEnvKey, true);
        }
      "
      @refresh-needed="() => loadOverview(viewEnvKey, true)"
    />

    <ReleaseDetailDrawer
      v-if="activeModal === 'detail' && detailRow"
      :env-label="ENV_LABELS[viewEnvKey]"
      :row="detailRow"
      :overview="currentOverview"
      @close="activeModal = null"
      @view-task="openLedgerTask"
    />

    <ReleaseRestoreDialog
      v-if="activeModal === 'restore'"
      :env-key="viewEnvKey"
      :domain="currentOverview?.domain || currentEnvSummary?.domain || ''"
      :backup-file="restoreFile"
      @close="activeModal = null"
      @started="onTaskStarted"
    />

    <ReleaseSyncDialog
      v-if="activeModal === 'sync'"
      :source-env="syncSourceEnv"
      :target-env="syncTargetEnv"
      @close="activeModal = null"
      @started="onTaskStarted"
    />

    <ReleaseTaskView
      v-if="activeModal === 'task'"
      :task="taskData"
      :title="activeTaskMeta?.title || '任务进度'"
      :task-error="taskError"
      :elapsed-text="taskElapsedText"
      :source-env="activeTaskMeta?.sourceEnv"
      @minimize="activeModal = null"
      @close="onTaskClose"
    />

    <ReleaseMaintenanceOverlay
      v-if="maintenanceState"
      :message="maintenanceState.message"
      :task-id="maintenanceState.taskId"
      :progress="maintenanceState.progress"
      :elapsed-text="taskElapsedText"
      :health-error="maintenanceHealthError"
    />
  </div>
</template>

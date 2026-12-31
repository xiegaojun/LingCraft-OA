<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ReleaseOverview, ReleaseVersionItem } from '@/api/release';
import {
  ENV_LABELS,
  actionLabel,
  formatBytes,
  formatDateTime,
  formatGb,
  latestDeployAttemptFailed,
  latestDeployEvent,
  metaBool,
  metaString,
  shortFingerprint,
  shortGitSha,
  versionString,
} from '../utils';

const props = defineProps<{
  envKey: 'test' | 'prod';
  isDev: boolean;
  overview: ReleaseOverview | null;
  loading: boolean;
  canPublish: boolean;
  canSwitch: boolean;
  canDelete: boolean;
  canPushToProd: boolean;
}>();

const emit = defineEmits<{
  refresh: [];
  openPublish: [mode: 'new' | 'existing'];
  openPushProd: [];
  openSwitch: [target?: ReleaseVersionItem];
  openDelete: [ids: string[]];
  openDetail: [row: ReleaseVersionItem];
}>();

const keyword = ref('');
const statusFilter = ref<'all' | 'available' | 'deleted'>('all');
const selected = ref<string[]>([]);
const envLabel = computed(() => ENV_LABELS[props.envKey]);

// 切换环境时清空勾选与过滤，避免跨环境误选同名版本
watch(
  () => props.envKey,
  () => {
    selected.value = [];
    keyword.value = '';
    statusFilter.value = 'all';
  },
);

watch(
  () => props.overview?.versions,
  (list) => {
    if (!list) return;
    const deletableIds = new Set(list.filter((v) => !v.isCurrent && !v.packageDeleted).map((v) => v.id));
    selected.value = selected.value.filter((id) => deletableIds.has(id));
  },
);

const sortedVersions = computed<ReleaseVersionItem[]>(() => {
  const list = props.overview?.versions ?? [];
  return [...list].sort((a, b) => {
    const rank = (v: ReleaseVersionItem) => (v.isCurrent ? 0 : v.packageDeleted ? 2 : 1);
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    return b.id.localeCompare(a.id);
  });
});

const filteredVersions = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return sortedVersions.value.filter((row) => {
    if (statusFilter.value === 'available' && (row.isCurrent || row.packageDeleted)) return false;
    if (statusFilter.value === 'deleted' && !row.packageDeleted) return false;
    if (!kw) return true;
    return (
      versionString(row).toLowerCase().includes(kw) ||
      row.id.toLowerCase().includes(kw) ||
      (row.gitSha ?? '').toLowerCase().includes(kw) ||
      (row.remark ?? '').toLowerCase().includes(kw)
    );
  });
});

const availableCount = computed(() => sortedVersions.value.filter((v) => !v.isCurrent && !v.packageDeleted).length);
const currentVersion = computed(() => props.overview?.versions.find((v) => v.isCurrent) ?? null);
const currentVersionNo = computed(() => versionString(currentVersion.value));
const currentId = computed(() => props.overview?.currentReleaseId ?? currentVersion.value?.id ?? null);
const currentEvent = computed(() => latestDeployEvent(props.overview?.events ?? [], currentId.value));
const currentBranch = computed(
  () =>
    metaString(currentVersion.value?.meta ?? null, 'gitBranch') ||
    metaString(currentVersion.value?.meta ?? null, 'branch') ||
    '—',
);
const currentDirty = computed(() => metaBool(currentVersion.value?.meta ?? null, 'dirty'));

const serviceBadge = computed<{ text: string; cls: string }>(() => {
  const s = props.overview?.serviceStatus;
  if (s === 'active') return { text: '运行中（active）', cls: 'green' };
  if (s === 'inactive') return { text: '已停止', cls: 'amber' };
  if (s === 'failed') return { text: '失败', cls: 'red' };
  if (s === 'test-mode') return { text: '测试模式', cls: '' };
  if (s === 'unreachable') return { text: '不可达', cls: '' };
  if (!s || s === 'unknown') return { text: '未知', cls: '' };
  return { text: s, cls: '' };
});

const stats = computed(() => props.overview?.serverStats ?? null);
const diskUsedPct = computed(() => {
  const s = stats.value;
  if (!s || !s.diskTotalBytes || s.diskUsedBytes === null) return 0;
  return Math.max(0, Math.min(100, Math.round((s.diskUsedBytes / s.diskTotalBytes) * 100)));
});
const diskLow = computed(() => {
  const free = stats.value?.diskFreeBytes;
  return typeof free === 'number' && free < 3 * 1024 ** 3;
});
const diskValueText = computed(() => {
  const s = stats.value;
  if (!s || s.diskTotalBytes === null || s.diskUsedBytes === null) return '—';
  return `已用 ${formatGb(s.diskUsedBytes)} / ${formatGb(s.diskTotalBytes)}`;
});
const diskSubText = computed(() => {
  const s = stats.value;
  if (!s || s.diskFreeBytes === null) return '磁盘数据暂不可用';
  return `可用 ${formatGb(s.diskFreeBytes)} · ${diskLow.value ? '低于 3GB，已禁止发布' : '低于 3GB 将拦截发布'}`;
});

const memUsedPct = computed(() => {
  const s = stats.value;
  if (!s || !s.memTotalBytes) return 0;
  return Math.max(0, Math.min(100, Math.round((s.memUsedBytes / s.memTotalBytes) * 100)));
});
const memValueText = computed(() => {
  const s = stats.value;
  if (!s) return '—';
  return `${formatBytes(s.memUsedBytes)} / ${formatBytes(s.memTotalBytes)}`;
});
const memSubText = computed(() => {
  const s = stats.value;
  if (!s || !s.loadavg?.length) return '负载 — · 单 worker 运行';
  return `负载 ${s.loadavg.map((n) => n.toFixed(2)).join(' / ')} · 单 worker 运行`;
});
const swapText = computed(() => {
  const s = stats.value;
  if (!s || s.swapTotalBytes === null || s.swapTotalBytes === undefined) return 'Swap 未采集（—）';
  if (s.swapFreeBytes === null || s.swapFreeBytes === undefined) {
    return `Swap 已用 — / ${formatBytes(s.swapTotalBytes)}`;
  }
  return `Swap 已用 ${formatBytes(Math.max(0, s.swapTotalBytes - s.swapFreeBytes))} / ${formatBytes(s.swapTotalBytes)}`;
});

const latestBackup = computed(() => props.overview?.backups?.[0] ?? null);
const backupValueText = computed(() => {
  if (!latestBackup.value) return '暂无备份';
  return `${formatBytes(latestBackup.value.sizeBytes)} · ${formatDateTime(latestBackup.value.mtime || latestBackup.value.createdAt)}`;
});

function isSelected(id: string): boolean {
  return selected.value.includes(id);
}

function toggleRow(id: string, checked: boolean): void {
  if (checked) {
    if (!selected.value.includes(id)) selected.value = [...selected.value, id];
  } else {
    selected.value = selected.value.filter((item) => item !== id);
  }
}

function toggleAll(checked: boolean): void {
  const selectable = filteredVersions.value.filter((v) => !v.isCurrent && !v.packageDeleted).map((v) => v.id);
  selected.value = checked ? [...new Set([...selected.value, ...selectable])] : [];
}

function switchFirst(): void {
  const first = sortedVersions.value.find((v) => !v.isCurrent && !v.packageDeleted);
  emit('openSwitch', first);
}

function deployEventOf(row: ReleaseVersionItem) {
  return latestDeployEvent(props.overview?.events ?? [], row.id);
}

function failedBadgeOf(row: ReleaseVersionItem): boolean {
  return !row.isCurrent && !row.packageDeleted && latestDeployAttemptFailed(props.overview?.events ?? [], row.id);
}
</script>

<template>
  <div class="rm-env-panel" data-testid="release-env-panel" :data-env="envKey">
    <div v-if="isDev" class="rm-banner">
      <span class="rm-banner-icon rm-signal-text">i</span>
      <span
        >当前为开发环境：可构建新程序包推送测试/生产，或将测试机已有版本包原样转推生产。版本包在本地预装纯生产依赖，服务器解压即用、零安装。</span
      >
    </div>
    <div v-else class="rm-banner warn">
      <span class="rm-banner-icon rm-signal-text">!</span>
      <span v-if="envKey === 'test'"
        >当前为测试环境本机视角：可查看与切换本机服务器留存的版本包、配置 SSL
        证书，并可将本机留存版本包推送到生产环境；不可构建新程序包（环境角色硬限制）。</span
      >
      <span v-else
        >当前为{{ envLabel }}本机视角：仅查看与切换本机服务器留存的版本包、配置 SSL
        证书；不可构建或跨机发布新版本（环境角色硬限制）。</span
      >
    </div>

    <div v-if="overview && !overview.reachable" class="rm-banner danger" data-testid="release-unreachable-banner">
      <div class="rm-banner-line">
        <span><b>!</b> 目标服务器暂不可达：{{ overview.message || '无法读取目标服务器状态' }}</span>
        <button type="button" class="rm-btn sm" @click="emit('refresh')">刷新状态重试</button>
      </div>
    </div>

    <div v-if="loading && !overview" class="rm-card rm-loading">正在读取目标服务器版本与运行状态…</div>

    <template v-if="overview">
      <div class="rm-card rm-current-card" data-testid="release-current-card">
        <div>
          <div class="rm-row">
            <span class="rm-text-3" style="font-size: 12px">当前运行版本</span>
            <span class="rm-badge" :class="serviceBadge.cls" data-testid="release-service-status-badge">{{
              serviceBadge.text
            }}</span>
          </div>
          <div class="ver-big-row">
            <span
              class="rm-version-big mono"
              :class="{ 'ver-version-xl': Boolean(currentVersionNo) }"
              data-testid="release-current-version"
              >{{ currentVersionNo || currentId || '未部署/无 current 指针' }}</span
            >
            <span v-if="currentVersionNo" class="rm-badge" data-testid="release-current-version-tag">版本号</span>
          </div>
          <div v-if="currentVersionNo" class="ver-relid-sub">
            <span class="relid-key">releaseId</span>
            <span class="mono" data-testid="release-current-id">{{ currentId || '—' }}</span>
          </div>
          <div class="rm-subline">{{ currentVersion?.remark || currentVersion?.meta?.remark || '—' }}</div>
        </div>
        <div class="rm-kv-grid">
          <div>
            Git 提交：<b class="mono">{{ shortGitSha(currentVersion?.gitSha) }}</b>
            <span class="rm-muted">({{ currentBranch }})</span>
            <span v-if="currentDirty" class="rm-badge amber" style="margin-left: 4px">dirty</span>
          </div>
          <div>
            构建时间：<b class="mono">{{ formatDateTime(currentVersion?.buildTime) }}</b>
          </div>
          <div>
            部署方式：<b data-testid="release-deploy-mode">{{
              currentEvent ? actionLabel(currentEvent.action, currentEvent.actionLabel) : '—'
            }}</b>
            <span class="rm-text-2"> · {{ currentEvent?.operator || '—' }}</span>
          </div>
          <div>
            上线时间：<b class="mono" data-testid="release-online-time">{{ formatDateTime(currentEvent?.time) }}</b>
          </div>
          <div>
            访问域名：<b class="mono">{{ overview.domain || '—' }}</b>
          </div>
          <div>
            包校验：<b class="mono">SHA-256 {{ shortFingerprint(currentVersion?.sha256) }}</b>
          </div>
        </div>
        <div style="display: flex; flex-direction: column; gap: 8px; align-items: stretch">
          <template v-if="isDev">
            <button
              v-if="canPublish"
              type="button"
              class="rm-btn primary"
              data-testid="release-publish-btn"
              :disabled="diskLow"
              :title="diskLow ? '磁盘可用空间低于 3GB，禁止发布' : ''"
              @click="emit('openPublish', 'new')"
            >
              ＋ 构建并发布新版本
            </button>
            <button
              v-if="canPublish"
              type="button"
              class="rm-btn plain-primary"
              data-testid="release-promote-btn"
              @click="emit('openPublish', 'existing')"
            >
              部署已有版本包（跨机转推）
            </button>
          </template>
          <template v-else>
            <button
              v-if="canPushToProd"
              type="button"
              class="rm-btn primary"
              data-testid="release-push-prod-btn"
              @click="emit('openPushProd')"
            >
              推送到生产环境
            </button>
            <button
              v-if="canSwitch"
              type="button"
              class="rm-btn plain-primary"
              data-testid="release-switch-first-btn"
              @click="switchFirst"
            >
              切换到指定版本
            </button>
            <div v-if="canPushToProd" class="rm-subline" style="text-align: center">
              将测试环境留存版本包原样部署并切换到生产环境
            </div>
            <div v-else-if="canSwitch" class="rm-subline" style="text-align: center">在本机已留存版本中安全切换</div>
          </template>
        </div>
      </div>

      <div class="rm-kpi-strip">
        <div class="rm-kpi">
          <div class="k-label">服务器系统盘 /</div>
          <div class="k-val mono" :class="{ 'warn-text': diskLow }">{{ diskValueText }}</div>
          <div class="rm-meter" :class="diskLow ? 'danger' : ''"><i :style="{ width: `${diskUsedPct}%` }"></i></div>
          <div class="rm-subline">{{ diskSubText }}</div>
        </div>
        <div class="rm-kpi">
          <div class="k-label">内存占用（低内存调优）</div>
          <div class="k-val mono">{{ memValueText }}</div>
          <div class="rm-meter amber"><i :style="{ width: `${memUsedPct}%` }"></i></div>
          <div class="rm-subline">{{ memSubText }}</div>
          <div class="rm-subline" data-testid="release-swap-text">{{ swapText }}</div>
        </div>
        <div class="rm-kpi">
          <div class="k-label">后端运行实例</div>
          <div class="k-val mono">127.0.0.1:{{ overview.backendPort }}</div>
          <div class="rm-subline">
            独立库 <b data-testid="release-db-name">{{ overview.dbName || '—' }}</b>
          </div>
          <div class="rm-subline">独立实例与端口 · 状态 {{ overview.serviceStatus || '—' }}</div>
        </div>
        <div class="rm-kpi">
          <div class="k-label">发布前数据库备份</div>
          <div class="k-val mono" style="font-size: 12px">{{ backupValueText }}</div>
          <div class="rm-subline">自动备份保留最近 20 份</div>
        </div>
      </div>

      <div class="rm-table-box" data-testid="release-version-table-box">
        <div class="rm-table-toolbar">
          <div class="rm-row" style="flex-wrap: wrap">
            <input
              v-model="keyword"
              class="rm-input"
              style="width: 220px"
              placeholder="搜索版本号 / Git SHA / 备注"
              data-testid="release-search-input"
            />
            <select v-model="statusFilter" class="rm-input" style="width: 136px" data-testid="release-status-filter">
              <option value="all">全部版本状态</option>
              <option value="available">可切换</option>
              <option value="deleted">已删除台账</option>
            </select>
            <span class="rm-muted" style="font-size: 12px">留存本机服务器全部版本 · 不按数量自动清理</span>
          </div>
          <div class="rm-row">
            <template v-if="canDelete">
              <span class="rm-text-2" style="font-size: 12px">已选 {{ selected.length }} 项</span>
              <button
                type="button"
                class="rm-btn danger-plain sm"
                data-testid="release-batch-delete-btn"
                :disabled="selected.length === 0"
                @click="emit('openDelete', [...selected])"
              >
                批量物理删除
              </button>
            </template>
            <button
              type="button"
              class="rm-btn sm"
              data-testid="release-refresh-btn"
              :disabled="loading"
              @click="emit('refresh')"
            >
              {{ loading ? '刷新中…' : '刷新状态' }}
            </button>
          </div>
        </div>
        <div class="rm-table-wrap">
          <table class="rm-table ver-table" data-testid="release-version-table">
            <colgroup>
              <col v-if="canDelete" style="width: 36px" />
              <col style="width: 144px" />
              <col />
              <col style="width: 128px" />
              <col style="width: 128px" />
              <col style="width: 204px" />
              <col style="width: 112px" />
              <col style="width: 216px" />
            </colgroup>
            <thead>
              <tr>
                <th v-if="canDelete">
                  <input
                    type="checkbox"
                    class="rm-checkbox"
                    aria-label="全选可删除版本"
                    :checked="
                      filteredVersions.some((v) => !v.isCurrent && !v.packageDeleted) &&
                      filteredVersions.filter((v) => !v.isCurrent && !v.packageDeleted).every((v) => isSelected(v.id))
                    "
                    @change="toggleAll(($event.target as HTMLInputElement).checked)"
                  />
                </th>
                <th title="版本号取自包元数据 version；releaseId 仍是唯一不可变标识">版本号</th>
                <th>版本包（不可变标识）</th>
                <th>运行状态</th>
                <th>Git / 包指纹</th>
                <th>最近部署方式与时间</th>
                <th>包体积</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="filteredVersions.length === 0">
                <td :colspan="canDelete ? 8 : 7" class="rm-muted" style="text-align: center; padding: 24px">
                  {{ keyword || statusFilter !== 'all' ? '没有匹配的版本记录' : '当前环境暂无留存版本包' }}
                </td>
              </tr>
              <tr
                v-for="row in filteredVersions"
                :key="row.id"
                :class="{ 'current-row': row.isCurrent, 'deleted-row': row.packageDeleted }"
                :data-testid="`release-row-${row.id}`"
              >
                <td v-if="canDelete">
                  <input
                    type="checkbox"
                    class="rm-checkbox"
                    :data-testid="`release-select-${row.id}`"
                    :checked="isSelected(row.id)"
                    :disabled="row.isCurrent || row.packageDeleted"
                    :title="
                      row.isCurrent ? '当前运行版本不可删除' : row.packageDeleted ? '包已删除' : '勾选用于批量物理删除'
                    "
                    @change="toggleRow(row.id, ($event.target as HTMLInputElement).checked)"
                  />
                </td>
                <td>
                  <div class="ver-cell-wrap">
                    <span
                      v-if="versionString(row)"
                      class="ver-cell-strong mono"
                      data-testid="release-version-cell"
                      :title="`版本号 ${versionString(row)}（包元数据 version）`"
                      >{{ versionString(row) }}</span
                    >
                    <span
                      v-else
                      class="ver-empty"
                      data-testid="release-version-cell"
                      title="历史版本包元数据未包含 version 字段"
                      >—</span
                    >
                    <span v-if="row.isCurrent" class="ver-current-mini" data-testid="release-version-current-badge"
                      >当前</span
                    >
                  </div>
                </td>
                <td>
                  <div
                    class="mono rm-strong release-id-text"
                    :title="`不可变 releaseId：${row.id}`"
                    :style="row.packageDeleted ? 'color: var(--lc-text-muted)' : ''"
                  >
                    {{ row.id }}
                  </div>
                  <div class="rm-subline" :title="row.remark || ''">{{ row.remark || '—' }}</div>
                </td>
                <td>
                  <span v-if="row.isCurrent" class="rm-badge green"><i class="rm-dot"></i>运行中</span>
                  <span v-else-if="row.packageDeleted" class="rm-badge">包已物理删除</span>
                  <span v-else class="rm-badge">可切换</span>
                  <div v-if="row.isPrevious && !row.isCurrent" style="margin-top: 4px">
                    <span class="rm-badge amber">上一回退版本</span>
                  </div>
                  <div v-if="failedBadgeOf(row)" style="margin-top: 4px">
                    <span class="rm-badge red" data-testid="release-failed-badge">上次发布失败</span>
                  </div>
                </td>
                <td>
                  <span class="mono rm-text-2">{{ shortGitSha(row.gitSha) }}</span>
                  <span v-if="metaBool(row.meta, 'dirty')" class="rm-badge amber" title="构建时工作区存在未提交改动"
                    >dirty</span
                  >
                  <div class="rm-subline mono" :title="row.sha256 || ''">{{ shortFingerprint(row.sha256) }}</div>
                </td>
                <td>
                  <template v-if="deployEventOf(row)">
                    <div class="rm-text-2">
                      {{ actionLabel(deployEventOf(row)?.action, deployEventOf(row)?.actionLabel) }}
                    </div>
                    <div class="rm-subline mono">
                      {{ formatDateTime(deployEventOf(row)?.time) }} · {{ deployEventOf(row)?.operator || '—' }}
                    </div>
                  </template>
                  <span v-else class="rm-muted">—</span>
                </td>
                <td>
                  <div class="mono">{{ row.packageDeleted ? '—' : formatBytes(row.sizeBytes) }}</div>
                  <div v-if="!row.packageDeleted && row.exclusiveBytes != null" class="rm-subline">
                    独占占用 {{ formatBytes(row.exclusiveBytes) }}
                  </div>
                </td>
                <td>
                  <div class="row-actions">
                    <template v-if="row.packageDeleted">
                      <button type="button" class="rm-btn text" disabled title="包已物理删除，不可再切换">
                        已不可切换
                      </button>
                    </template>
                    <template v-else-if="row.isCurrent">
                      <span class="rm-muted" style="font-size: 12px; padding: 0 4px">当前运行中</span>
                    </template>
                    <template v-else>
                      <button
                        v-if="canSwitch"
                        type="button"
                        class="rm-btn text"
                        data-testid="release-switch-btn"
                        :data-release-id="row.id"
                        @click="emit('openSwitch', row)"
                      >
                        切换到该版本
                      </button>
                      <button
                        v-if="canDelete"
                        type="button"
                        class="rm-btn text danger"
                        data-testid="release-delete-one-btn"
                        :data-release-id="row.id"
                        @click="emit('openDelete', [row.id])"
                      >
                        物理删除
                      </button>
                    </template>
                    <button
                      type="button"
                      class="rm-btn text"
                      data-testid="release-ledger-btn"
                      :data-release-id="row.id"
                      @click="emit('openDetail', row)"
                    >
                      台账
                    </button>
                    <button
                      v-if="row.isCurrent && canDelete"
                      type="button"
                      class="rm-btn text danger"
                      disabled
                      title="当前运行版本不可删除"
                    >
                      物理删除
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="rm-table-footer">
          <span
            >共 {{ sortedVersions.length }} 个版本记录（{{ availableCount }} 个可切换） ·
            物理删除仅删程序目录，保留历史台账</span
          >
          <span class="mono">{{ filteredVersions.length }} 条 · 全量展示</span>
        </div>
      </div>
    </template>
  </div>
</template>

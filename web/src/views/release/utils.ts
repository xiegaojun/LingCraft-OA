import type { ReleaseEnvKey, ReleaseEventItem, ReleaseVersionItem } from '@/api/release';

export const ENV_LABELS: Record<ReleaseEnvKey, string> = {
  test: '测试环境',
  prod: '生产环境',
};

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

export function formatGb(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function shortGitSha(sha: string | null | undefined): string {
  if (!sha) return '—';
  return sha.slice(0, 7);
}

export function shortFingerprint(sha: string | null | undefined): string {
  if (!sha) return '—';
  if (sha.length <= 14) return sha;
  return `${sha.slice(0, 8)}..${sha.slice(-4)}`;
}

export function metaBool(meta: Record<string, unknown> | null, key: string): boolean {
  return Boolean(meta && meta[key] === true);
}

export function metaString(meta: Record<string, unknown> | null, key: string): string {
  return meta && typeof meta[key] === 'string' ? String(meta[key]) : '';
}

/** 版本包版本号：优先 release-meta.json 的 version，其次 web/version.json 的 version；旧包缺失返回 '' */
export function versionString(
  row: { meta: Record<string, unknown> | null; version: Record<string, unknown> | null } | null | undefined,
): string {
  if (!row) return '';
  const fromMeta = metaString(row.meta, 'version').trim();
  if (fromMeta) return fromMeta;
  return metaString(row.version, 'version').trim();
}

const ACTION_LABELS: Record<string, string> = {
  publish: '新版本发布',
  promote: '跨机转推部署',
  switch: '版本切换',
  delete: '物理删除',
  ssl: 'SSL 证书应用',
  'db-restore': '数据库恢复',
  bootstrap: '服务器初始化',
  sync: '环境数据同步',
};

export function actionLabel(action: string | undefined, rawLabel?: string): string {
  if (rawLabel && rawLabel.trim()) return rawLabel;
  if (!action) return '—';
  return ACTION_LABELS[action] ?? action;
}

const DEPLOY_ACTIONS = new Set(['publish', 'promote', 'switch']);

/** 某版本最近一次「成功」发布/转推/切换事件（用于行内「最近部署方式与时间」与当前卡片上线信息） */
export function latestDeployEvent(
  events: ReleaseEventItem[],
  releaseId: string | null | undefined,
): ReleaseEventItem | undefined {
  if (!releaseId) return undefined;
  return events.find(
    (ev) => ev.status === 'success' && DEPLOY_ACTIONS.has(String(ev.action)) && ev.releaseId === releaseId,
  );
}

/** 该版本最近一次发布/转推/切换尝试是否失败（events 按时间倒序，首个匹配事件即最近一次尝试） */
export function latestDeployAttemptFailed(events: ReleaseEventItem[], releaseId: string | null | undefined): boolean {
  if (!releaseId) return false;
  const latest = events.find((ev) => DEPLOY_ACTIONS.has(String(ev.action)) && ev.releaseId === releaseId);
  return latest?.status === 'failed';
}

/** 与某版本相关的台账事件（含删除事件的 releaseIds 数组） */
export function eventsForVersion(events: ReleaseEventItem[], row: ReleaseVersionItem): ReleaseEventItem[] {
  return events.filter(
    (ev) =>
      ev.releaseId === row.id ||
      (Array.isArray(ev.releaseIds) && ev.releaseIds.includes(row.id)) ||
      ev.previousReleaseId === row.id,
  );
}

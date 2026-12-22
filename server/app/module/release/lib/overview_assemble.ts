import type { SysDeployEnv } from '../model/SysDeployEnv.ts';

/** 本机与远端共用的原始环境事实结构 */
export interface EnvFacts {
  currentRealpath: string | null;
  stateHasPrevious: boolean;
  statePreviousReleaseId: string | null;
  dirs: Array<{
    id: string;
    meta: Record<string, unknown> | null;
    version: Record<string, unknown> | null;
    sizeBytes: number;
    exclusiveBytes?: number;
    mtime: string | null;
  }>;
  eventsText: string | null;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  memTotalBytes: number;
  memFreeBytes: number;
  swapTotalBytes?: number | null;
  swapFreeBytes?: number | null;
  dbName?: string | null;
  sslMeta?: Record<string, unknown> | null;
  loadavg: number[];
  serviceActive: string | null;
  backups: Array<{ file: string; sizeBytes: number; createdAt: string; mtime: string }>;
}

export function isValidReleaseId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 80 &&
    !value.startsWith('.') &&
    !value.includes('..') &&
    /^[A-Za-z0-9._-]+$/.test(value)
  );
}

export function readCertMetaObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function toEnvSummaryDto(row: SysDeployEnv) {
  return {
    envKey: row.envKey,
    serverId: row.serverId === null || row.serverId === undefined ? null : Number(row.serverId),
    domain: row.domain,
    backendPort: Number(row.backendPort),
    sslMode: row.sslMode,
    certMeta: readCertMetaObject(row.certMeta),
    maintenanceMode: Boolean(row.maintenanceMode),
    updatedAt: toIso(row.updatedAt),
  };
}

function toEnvSummaryDtoExtra(row: SysDeployEnv) {
  return {
    domain: row.domain,
    sslMode: row.sslMode,
    backendPort: Number(row.backendPort),
    certMeta: readCertMetaObject(row.certMeta),
  };
}

export function parseEventLines(text: string | null): Array<Record<string, unknown>> {
  if (!text) return [];
  const events: Array<Record<string, unknown> & { __idx: number; __ts: number }> = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const ts = typeof record.time === 'string' ? Date.parse(record.time) : NaN;
        events.push({ ...record, __idx: idx, __ts: Number.isNaN(ts) ? 0 : ts });
      }
    } catch {
      // 跳过损坏的 JSON 行
    }
  });
  events.sort((a, b) => (b.__ts !== a.__ts ? b.__ts - a.__ts : b.__idx - a.__idx));
  return events.map(({ __idx: _idx, __ts: _ts, ...rest }) => rest);
}

/** 合并磁盘版本目录 + 台账事件 -> 版本列表 / 当前版本 / 上一版本 / 已物理删除占位项 */
export function assembleOverview(envKey: string, facts: EnvFacts, row: SysDeployEnv, releaseTestMode: boolean) {
  const eventsAll = parseEventLines(facts.eventsText);
  const onDiskIds = new Set(facts.dirs.map((d) => d.id));

  let currentReleaseId: string | null = null;
  if (facts.currentRealpath) {
    const base = facts.currentRealpath.split(/[\\/]/).filter(Boolean).pop() ?? '';
    currentReleaseId = isValidReleaseId(base) ? base : null;
  }

  let previousReleaseId: string | null = null;
  if (facts.stateHasPrevious) {
    previousReleaseId = isValidReleaseId(facts.statePreviousReleaseId) ? facts.statePreviousReleaseId : null;
  } else {
    const successEvents = eventsAll.filter(
      (ev) => ev.status === 'success' && (ev.action === 'publish' || ev.action === 'promote' || ev.action === 'switch'),
    );
    if (successEvents.length > 0) {
      const latestPrev = successEvents[0].previousReleaseId;
      if (typeof latestPrev === 'string' && latestPrev) {
        previousReleaseId = latestPrev;
      } else if (successEvents.length >= 2 && isValidReleaseId(successEvents[1].releaseId)) {
        previousReleaseId = successEvents[1].releaseId as string;
      }
    }
  }

  const versions: Array<Record<string, unknown>> = facts.dirs
    .map((d) => {
      const metaRemark = typeof d.meta?.remark === 'string' ? d.meta.remark : null;
      const verRemark = typeof d.version?.remark === 'string' ? (d.version.remark as string) : null;
      const gitSha =
        (typeof d.meta?.gitSha === 'string' ? d.meta.gitSha : null) ??
        (typeof d.version?.gitSha === 'string' ? (d.version.gitSha as string) : null);
      const buildTime =
        (typeof d.meta?.buildTime === 'string' ? d.meta.buildTime : null) ??
        (typeof d.version?.buildTime === 'string' ? (d.version.buildTime as string) : null);
      return {
        id: d.id,
        meta: d.meta,
        version: d.version,
        remark: metaRemark ?? verRemark,
        gitSha,
        buildTime,
        sha256: typeof d.meta?.sha256 === 'string' ? d.meta.sha256 : null,
        sizeBytes: d.sizeBytes,
        exclusiveBytes: typeof d.exclusiveBytes === 'number' ? d.exclusiveBytes : d.sizeBytes,
        isCurrent: d.id === currentReleaseId,
        isPrevious: d.id === previousReleaseId,
        packageDeleted: false,
        status: d.id === currentReleaseId ? 'running' : 'available',
        updatedAt: d.mtime,
      };
    })
    .sort((a, b) => String(b.id).localeCompare(String(a.id)));

  const deletedIds = new Set<string>();
  for (const ev of eventsAll) {
    if (ev.action !== 'delete') continue;
    if (Array.isArray(ev.releaseIds)) {
      for (const id of ev.releaseIds) {
        if (isValidReleaseId(id)) deletedIds.add(id);
      }
    }
    if (isValidReleaseId(ev.releaseId)) deletedIds.add(ev.releaseId);
  }
  for (const id of deletedIds) {
    if (!onDiskIds.has(id)) {
      versions.push({
        id,
        meta: null,
        version: null,
        remark: null,
        gitSha: null,
        buildTime: null,
        sha256: null,
        sizeBytes: 0,
        exclusiveBytes: 0,
        isCurrent: false,
        isPrevious: false,
        packageDeleted: true,
        status: 'deleted',
        updatedAt: null,
      });
    }
  }

  const events = eventsAll.slice(0, 200).map((ev) => ({
    ...ev,
    packageDeleted: typeof ev.releaseId === 'string' && ev.releaseId !== '' ? !onDiskIds.has(ev.releaseId) : false,
  }));

  const diskTotal = facts.diskTotalBytes;
  const diskFree = facts.diskFreeBytes;
  const sslMeta = facts.sslMeta && typeof facts.sslMeta === 'object' ? facts.sslMeta : null;
  const sslDomain = sslMeta && typeof sslMeta.domain === 'string' && sslMeta.domain ? sslMeta.domain : null;
  const rawSslMode = sslMeta ? (sslMeta.sslMode ?? sslMeta.mode) : null;
  const sslModeValue = rawSslMode === 'manual' || rawSslMode === 'certbot' ? rawSslMode : null;
  const baseExtra = toEnvSummaryDtoExtra(row);
  return {
    envKey,
    reachable: true as const,
    currentReleaseId,
    previousReleaseId,
    versions,
    events,
    serverStats: {
      diskTotalBytes: diskTotal,
      diskFreeBytes: diskFree,
      diskUsedBytes: diskTotal !== null && diskFree !== null ? diskTotal - diskFree : null,
      memTotalBytes: facts.memTotalBytes,
      memFreeBytes: facts.memFreeBytes,
      memUsedBytes: Math.max(0, facts.memTotalBytes - facts.memFreeBytes),
      swapTotalBytes: typeof facts.swapTotalBytes === 'number' ? facts.swapTotalBytes : null,
      swapFreeBytes: typeof facts.swapFreeBytes === 'number' ? facts.swapFreeBytes : null,
      loadavg: facts.loadavg,
    },
    serviceStatus:
      typeof facts.serviceActive === 'string' && facts.serviceActive.trim()
        ? facts.serviceActive.trim()
        : releaseTestMode
          ? 'test-mode'
          : 'unknown',
    backups: facts.backups,
    ...baseExtra,
    domain: sslDomain ?? baseExtra.domain,
    sslMode: sslModeValue ?? baseExtra.sslMode,
    certMeta: sslMeta ? { ...sslMeta } : baseExtra.certMeta,
    dbName: typeof facts.dbName === 'string' && facts.dbName ? facts.dbName : null,
  };
}

import type { ReleaseEnvKey, ReleaseTaskEnvKey } from '@/api/release';

export const SYNC_PENDING_STORAGE_KEY = 'lingcraft_oa_sync_pending';

/** 同步完成（维护态解除）后、登录前落盘的待展示结果标记；重新登录后读取任务结果并清除 */
export interface PendingSyncNotice {
  taskId: string;
  envKey: ReleaseTaskEnvKey;
  sourceEnv: ReleaseEnvKey;
  sourceLabel: string;
  createdAt: number;
}

export function writePendingSyncNotice(notice: PendingSyncNotice): void {
  localStorage.setItem(SYNC_PENDING_STORAGE_KEY, JSON.stringify(notice));
}

export function readPendingSyncNotice(): PendingSyncNotice | null {
  try {
    const raw = localStorage.getItem(SYNC_PENDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingSyncNotice> | null;
    if (
      !parsed ||
      typeof parsed.taskId !== 'string' ||
      (parsed.envKey !== 'dev' && parsed.envKey !== 'test' && parsed.envKey !== 'prod') ||
      (parsed.sourceEnv !== 'test' && parsed.sourceEnv !== 'prod') ||
      typeof parsed.sourceLabel !== 'string'
    ) {
      return null;
    }
    return {
      taskId: parsed.taskId,
      envKey: parsed.envKey,
      sourceEnv: parsed.sourceEnv,
      sourceLabel: parsed.sourceLabel,
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function clearPendingSyncNotice(): void {
  localStorage.removeItem(SYNC_PENDING_STORAGE_KEY);
}

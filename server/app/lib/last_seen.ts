/** last_seen_at 写入节流间隔（60 秒） */
export const LAST_SEEN_WRITE_INTERVAL_MS = 60_000;

/**
 * 是否应刷新 last_seen_at：仅当当前记录为空、无法解析或距上次记录已超过 60 秒时刷新。
 * 直接读取认证中间件已按主键查出的用户行 lastSeenAt 判定，不额外增加读查询，也能感知外部写入/离线值。
 */
export function needsLastSeenRefresh(lastSeenAt: Date | string | null | undefined, now: number = Date.now()): boolean {
  if (lastSeenAt === null || lastSeenAt === undefined || lastSeenAt === '') {
    return true;
  }
  const timestamp = lastSeenAt instanceof Date ? lastSeenAt.getTime() : new Date(lastSeenAt).getTime();
  return Number.isNaN(timestamp) || now - timestamp >= LAST_SEEN_WRITE_INTERVAL_MS;
}

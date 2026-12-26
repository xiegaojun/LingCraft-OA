/** 判断是否为 MySQL 唯一键冲突（ER_DUP_ENTRY / errno 1062） */
export function isDuplicateKeyError(error: unknown): boolean {
  const err = error as { code?: string; errno?: number } | null;
  return err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062;
}

/** 判断是否为表不存在（ER_NO_SUCH_TABLE / errno 1146）：调用方按空结果/不存在处理 */
export function isMissingTableError(error: unknown): boolean {
  const err = error as { code?: string; errno?: number } | null;
  return err?.code === 'ER_NO_SUCH_TABLE' || err?.errno === 1146;
}

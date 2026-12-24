/** 判断是否为 MySQL 唯一键冲突（ER_DUP_ENTRY / errno 1062） */
export function isDuplicateKeyError(error: unknown): boolean {
  const err = error as { code?: string; errno?: number } | null;
  return err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062;
}

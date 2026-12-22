import type { Literal, QueryOptions } from 'leoric';

/**
 * 原始参数化 SQL 包装（Leoric 模型静态 query）：
 * 以 `model: null` 关闭行实例化，直接拿到驱动结果（rows / insertId / affectedRows，列名为数据库原始列名）。
 * 所有调用方一律走占位符传值，表名/列名只能来自已校验元数据并加反引号。
 */
export interface RawQueryResult {
  rows?: Record<string, unknown>[];
  insertId?: number | string;
  affectedRows?: number;
}

interface RawQueryable {
  query: (sql: string, values?: Literal[] | QueryOptions, opts?: QueryOptions) => Promise<unknown>;
}

/** 执行原始参数化 SQL，返回驱动结果（空结果归一为 {}）；传入 connection 时在指定事务连接上执行 */
export async function rawQuery(
  realm: RawQueryable,
  sql: string,
  params: unknown[] = [],
  connection?: unknown,
): Promise<RawQueryResult> {
  // model: null 关闭 Leoric 行实例化（由 leoric 补丁透传给驱动，不在 QueryOptions 类型声明中）
  const options = { model: null, ...(connection ? { connection } : {}) } as unknown as QueryOptions;
  const result = (await realm.query(sql, params as Literal[], options)) as RawQueryResult | null;
  return result ?? {};
}

/** 取原始查询结果行（rows 缺失或非数组时返回空数组） */
export function rawQueryRows(result: RawQueryResult): Record<string, unknown>[] {
  return Array.isArray(result.rows) ? result.rows : [];
}

/** 生成 IN 子句的 `?, ?` 占位符列表（配合参数数组传值，不拼接用户输入） */
export function inPlaceholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(', ');
}

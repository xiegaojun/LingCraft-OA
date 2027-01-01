import { ApiError } from './api_response.ts';

/** 是否为普通对象（非 null、非数组的对象）；用作类型守卫 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 校验入参为非数组对象；否则抛出 400「请求参数格式错误」 */
export function requireObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, '请求参数格式错误');
  }
  return input as Record<string, unknown>;
}

/** 解析严格布尔开关入参：仅接受 true/false，其余值（null/字符串/数字/对象等）抛 400（message 由调用方提供） */
export function parseBooleanFlag(value: unknown, message: string): boolean {
  if (typeof value !== 'boolean') {
    throw new ApiError(400, message);
  }
  return value;
}

/**
 * 解析 URL 查询中的正整数 ID 列表（逗号分隔字符串或重复查询参数数组）：
 * - 未传或空串返回 `[]`；
 * - 每个元素必须是正整数，非整数/负数/空段抛 400；
 * - 若传入 `max`，按去重前原始 token 数校验上限，超出抛 400；
 * - 返回去重保序的正整数数组。
 */
export function parsePositiveIdListParam(
  raw: unknown,
  options: { max?: number; errorMessage?: string } = {},
): number[] {
  const message = options.errorMessage ?? 'ID 参数不正确';
  if (raw === undefined || raw === null || raw === '') {
    return [];
  }
  const sources = Array.isArray(raw) ? raw : [raw];
  const tokens: string[] = [];
  for (const source of sources) {
    if (typeof source === 'number') {
      if (Number.isSafeInteger(source) && source > 0) {
        tokens.push(String(source));
        continue;
      }
      throw new ApiError(400, message);
    }
    if (typeof source !== 'string') {
      throw new ApiError(400, message);
    }
    if (source.trim() === '') {
      if (sources.length === 1) {
        return [];
      }
      throw new ApiError(400, message);
    }
    for (const part of source.split(',')) {
      tokens.push(part.trim());
    }
  }
  if (options.max !== undefined && tokens.length > options.max) {
    throw new ApiError(400, message);
  }
  const ids = new Set<number>();
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      throw new ApiError(400, message);
    }
    const id = Number(token);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new ApiError(400, message);
    }
    ids.add(id);
  }
  return [...ids];
}

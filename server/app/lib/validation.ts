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

import { ApiError } from './api_response.ts';

/** 校验入参为非数组对象；否则抛出 400「请求参数格式错误」 */
export function requireObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, '请求参数格式错误');
  }
  return input as Record<string, unknown>;
}

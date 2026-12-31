/** 统一的 API 响应封装：{ code, message, data }，成功 code = 0 */
export interface ApiEnvelope<T = unknown> {
  code: number;
  message: string;
  data: T;
}

export function success<T>(data: T, message = 'ok'): ApiEnvelope<T> {
  return { code: 0, message, data };
}

export function failure(status: number, message: string, data: unknown = null): ApiEnvelope<unknown> {
  return { code: status, message, data };
}

/**
 * 业务错误：由 errorHandler 中间件统一转换为 `{ code, message, data: null }` 响应。
 * status 同时作为 HTTP 状态码与响应体 code（400 参数错误 / 401 未认证 / 403 无权限 / 404 不存在）。
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: number;

  constructor(status: number, message: string, code: number = status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function sendError(
  ctx: { status: number; body: unknown },
  status: number,
  message: string,
  code: number = status,
): void {
  ctx.status = status;
  ctx.body = { code, message, data: null } satisfies ApiEnvelope<null>;
}

import type { Context, Next } from 'egg';
import { ApiError, failure } from '../lib/api_response.ts';

/**
 * 统一错误响应中间件：任何未捕获错误均转换为 `{ code, message, data: null }`。
 * - ApiError：使用其 status/code 与业务 message
 * - Koa ctx.throw 错误（含 status）：使用其状态码
 * - 其它未知错误：500，且不向前端泄漏内部错误细节
 */
export default function errorHandlerMiddleware() {
  return async function errorHandler(ctx: Context, next: Next): Promise<void> {
    try {
      await next();
      // 未匹配到任何路由
      if (ctx.status === 404 && !ctx.body) {
        ctx.status = 404;
        ctx.body = failure(404, '接口不存在');
      }
    } catch (error) {
      if (error instanceof ApiError) {
        ctx.status = error.status;
        ctx.body = failure(error.code, error.message);
        return;
      }
      const err = error as { status?: number; statusCode?: number; message?: string };
      const rawStatus = err.status ?? err.statusCode;
      const status = typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
      if (status >= 500) {
        ctx.logger.error('[errorHandler] %s', (error as Error)?.stack ?? String(error));
      }
      ctx.status = status;
      ctx.body = failure(status, status >= 500 ? '服务器内部错误' : err.message || '请求错误');
    }
  };
}

import type { Context, Next } from 'egg';
import { failure } from '../lib/api_response.ts';
import {
  getMaintenanceState,
  MAINTENANCE_RETRY_AFTER_SECONDS,
} from '../lib/maintenance_state.ts';

const HEALTH_PATH = '/api/health';

/**
 * 进程内维护闸门中间件（票 #101）：位于 errorHandler 之后、auth 之前。
 * 维护态下所有 /api/* 返回 503（含 data.maintenance 与 Retry-After），仅放行 /api/health；
 * OPTIONS 预检放行以保留 CORS 响应头，非 /api 请求不受影响。
 */
export default function maintenanceMiddleware() {
  return async function maintenance(ctx: Context, next: Next): Promise<void> {
    const state = getMaintenanceState();
    if (!state.active) {
      await next();
      return;
    }
    const isApiRequest = ctx.path === '/api' || ctx.path.startsWith('/api/');
    if (!isApiRequest || ctx.method === 'OPTIONS' || ctx.path === HEALTH_PATH) {
      await next();
      return;
    }
    ctx.set('Retry-After', String(MAINTENANCE_RETRY_AFTER_SECONDS));
    ctx.status = 503;
    ctx.body = failure(503, state.message, { maintenance: state });
  };
}

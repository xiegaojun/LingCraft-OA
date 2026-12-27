import jwt from 'jsonwebtoken';
import type { Application, Context, Next } from 'egg';
import { sendError } from '../lib/api_response.ts';
import { verifyAccessToken, type JwtConfig } from '../lib/jwt.ts';
import { needsLastSeenRefresh } from '../lib/last_seen.ts';
import { SysUser } from '../module/auth/model/SysUser.ts';

export interface AuthMiddlewareOptions {
  /** 无需登录即可访问的 /api 路径（精确匹配） */
  publicPaths?: string[];
}

const BEARER_TOKEN_PATTERN = /^Bearer\s+(\S+)$/i;

/**
 * JWT 鉴权中间件（ADR-0001：Authorization: Bearer <token>，不使用 Cookie）。
 * 保护 /api 下除 publicPaths 外的所有接口；校验失败返回 401 统一响应。
 * 校验通过后把当前用户挂到 ctx.currentUser。
 */
export default function authMiddleware(options: AuthMiddlewareOptions, app: Application) {
  const publicPaths = new Set(options?.publicPaths ?? []);
  const jwtConfig: JwtConfig = app.config.jwt;
  // 仅在写库在途期间去重并发请求，写库完成后即移除（不跨请求缓存状态）
  const lastSeenInflight = new Set<number>();

  return async function auth(ctx: Context, next: Next): Promise<void> {
    const isApiRequest = ctx.path === '/api' || ctx.path.startsWith('/api/');
    if (!isApiRequest || ctx.method === 'OPTIONS' || publicPaths.has(ctx.path)) {
      await next();
      return;
    }

    const token = extractBearerToken(ctx.get('authorization'));
    if (!token) {
      sendError(ctx, 401, '未登录，请先登录');
      return;
    }

    let userId: number;
    try {
      const payload = verifyAccessToken(token, jwtConfig);
      userId = Number(payload.sub);
    } catch (error) {
      const expired = error instanceof jwt.TokenExpiredError;
      sendError(ctx, 401, expired ? '登录已过期，请重新登录' : '登录凭证无效，请重新登录');
      return;
    }

    if (!Number.isFinite(userId)) {
      sendError(ctx, 401, '登录凭证无效，请重新登录');
      return;
    }

    const user = await SysUser.findOne({ id: userId });
    if (!user || user.isDeleted) {
      sendError(ctx, 401, '登录凭证无效，请重新登录');
      return;
    }
    if (user.status !== 'enabled') {
      sendError(ctx, 401, '账号已停用，请联系管理员');
      return;
    }

    ctx.currentUser = user;
    // 受保护请求按需刷新最近认证时间（用于用户管理「是否在线」列）：
    // 仅当 last_seen_at 为空或距今 >=60s 才按主键 UPDATE，加在途去重防并发写风暴；写失败只告警不阻断请求
    if (needsLastSeenRefresh(user.lastSeenAt) && !lastSeenInflight.has(userId)) {
      lastSeenInflight.add(userId);
      try {
        await SysUser.update({ id: user.id }, { lastSeenAt: new Date() });
      } catch (error) {
        ctx.logger.warn('[auth] refresh last_seen_at failed for user %d: %s', userId, (error as Error).message);
      } finally {
        lastSeenInflight.delete(userId);
      }
    }
    await next();
  };
}

function extractBearerToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const matched = BEARER_TOKEN_PATTERN.exec(header.trim());
  return matched ? matched[1] : null;
}

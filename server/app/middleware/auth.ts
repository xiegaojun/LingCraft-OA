import jwt from 'jsonwebtoken';
import type { Application, Context, Next } from 'egg';
import { sendError } from '../lib/api_response.ts';
import { verifyAccessToken, type JwtConfig } from '../lib/jwt.ts';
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
    if (!user) {
      sendError(ctx, 401, '登录凭证无效，请重新登录');
      return;
    }
    if (user.status !== 'enabled') {
      sendError(ctx, 401, '账号已停用，请联系管理员');
      return;
    }

    ctx.currentUser = user;
    // 受保护请求刷新最近认证时间（用于用户管理「是否在线」列）
    await SysUser.update({ id: user.id }, { lastSeenAt: new Date() });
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

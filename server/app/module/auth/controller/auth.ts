import { HTTPBody, HTTPContext, HTTPController, HTTPMethod, HTTPMethodEnum, Inject, type Context } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { AuthService, type LoginResult, type UserInfo } from '../service/AuthService.ts';

/**
 * 认证接口（/api 前缀，统一响应 { code, message, data }，成功 code = 0）。
 * 除 /api/auth/login、/api/auth/logout 外均需 `Authorization: Bearer <token>`（由 auth 中间件校验）。
 */
@HTTPController({ path: '/api/auth' })
export class AuthController {
  @Inject()
  private readonly authService: AuthService;

  /** 登录：账号 + 密码 → 签发 24h JWT */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/login' })
  async login(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<LoginResult>> {
    const result = await this.authService.login(body, ctx.app.config.jwt);
    return success(result);
  }

  /** 当前登录用户信息（含菜单权限集合与按钮权限码集合） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/me' })
  async me(@HTTPContext() ctx: Context): Promise<ApiEnvelope<UserInfo>> {
    // ctx.currentUser 由 auth 中间件在校验 JWT 后注入
    return success(await this.authService.getUserInfo(ctx.currentUser!));
  }

  /** 登出：JWT 无状态；携带有效令牌时置该用户离线（清空最近认证时间），前端负责清除本地令牌 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/logout' })
  async logout(@HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.authService.logout(ctx.get('authorization'), ctx.app.config.jwt);
    return success(null);
  }
}

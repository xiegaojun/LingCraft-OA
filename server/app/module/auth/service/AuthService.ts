import { compare } from 'bcryptjs';
import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { signAccessToken, verifyAccessToken, type JwtConfig } from '../../../lib/jwt.ts';
import { getRuntimeEnv, type RuntimeEnv } from '../../../lib/runtime_env.ts';
import { FileService } from '../../file/service/FileService.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { isSuperAdmin, SysUser } from '../model/SysUser.ts';

export interface UserInfo {
  id: number;
  username: string;
  name: string;
  /** 头像免登录直链（/files/<uuid>）；未设置头像时为 null（前端显示默认首字母头像） */
  avatarUrl: string | null;
  isSuperAdmin: boolean;
  /** 菜单权限：可访问菜单 id 集合（按菜单排序值升序；admin 为全部菜单） */
  menuIds: number[];
  /** 菜单权限：可访问的内置菜单 code 集合（admin 为全部内置菜单） */
  menuCodes: string[];
  /** 按钮权限码集合：所有角色按钮权限的并集（admin 为全部按钮权限码） */
  buttonCodes: string[];
  /** 平台运行环境角色（LC_RUNTIME_ENV，默认 development；与 Egg env 无关） */
  runtimeEnv: RuntimeEnv;
}

export interface LoginResult {
  token: string;
  expiresIn: number;
  user: UserInfo;
}

function parseCredentials(input: unknown): { username: string; password: string } {
  if (!input || typeof input !== 'object') {
    throw new ApiError(400, '请输入账号和密码');
  }
  const { username, password } = input as Record<string, unknown>;
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    throw new ApiError(400, '请输入账号和密码');
  }
  return { username: username.trim(), password };
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class AuthService {
  @Inject()
  private readonly SysUser: typeof SysUser;

  @Inject()
  private readonly permissionService: PermissionService;

  @Inject()
  private readonly fileService: FileService;

  /**
   * 账号 + 密码登录：校验通过后签发 24h JWT。
   * - 账号不存在或密码错误：401「账号或密码错误」
   * - 停用用户：403「账号已停用」
   */
  async login(input: unknown, jwtConfig: JwtConfig): Promise<LoginResult> {
    const { username, password } = parseCredentials(input);

    const user = await this.SysUser.findOne({ username });
    if (!user || user.isDeleted) {
      throw new ApiError(401, '账号或密码错误');
    }
    const passwordMatched = await compare(password, user.passwordHash);
    if (!passwordMatched) {
      throw new ApiError(401, '账号或密码错误');
    }
    if (user.status !== 'enabled') {
      throw new ApiError(403, '账号已停用，请联系管理员');
    }

    const token = signAccessToken({ sub: String(user.id), username: user.username }, jwtConfig);
    // 登录即视为在线（刷新 last_seen_at）
    await this.SysUser.update({ id: user.id }, { lastSeenAt: new Date() });
    return {
      token,
      expiresIn: jwtConfig.expiresInSeconds,
      user: await this.getUserInfo(user),
    };
  }

  /**
   * 登出：置离线（清空 last_seen_at）。登出接口保持公开（JWT 无状态），
   * 携带有效 Bearer 令牌时清除该用户的最近认证时间；缺失或无效令牌同样返回成功（幂等）。
   */
  async logout(authorizationHeader: string | undefined, jwtConfig: JwtConfig): Promise<void> {
    const matched = /^Bearer\s+(\S+)$/i.exec((authorizationHeader ?? '').trim());
    if (!matched) {
      return;
    }
    try {
      const payload = verifyAccessToken(matched[1], jwtConfig);
      const userId = Number(payload.sub);
      if (Number.isFinite(userId)) {
        await this.SysUser.update({ id: userId }, { lastSeenAt: null });
      }
    } catch {
      // 令牌无效/过期时登出仍视为成功
    }
  }

  /** 当前用户信息（含菜单权限集合与按钮权限码集合，实时按角色计算） */
  async getUserInfo(user: SysUser): Promise<UserInfo> {
    const permissions = await this.permissionService.getUserPermissions(user);
    return {
      id: Number(user.id),
      username: user.username,
      name: user.name,
      avatarUrl: await this.fileService.getAvatarUrl(user),
      isSuperAdmin: isSuperAdmin(user),
      menuIds: permissions.menuIds,
      menuCodes: permissions.menuCodes,
      buttonCodes: permissions.buttonCodes,
      runtimeEnv: getRuntimeEnv(),
    };
  }
}

import { HTTPBody, HTTPContext, HTTPController, HTTPMethod, HTTPMethodEnum, Inject, type Context } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { ProfileService, type ProfileInfo } from '../service/ProfileService.ts';

/**
 * 个人中心接口（/api 前缀，统一响应 { code, message, data }）。
 * 仅作用于当前令牌用户本人（无 :id 路径参数；请求体中的他人标识/特权字段被忽略）。
 * 需登录且拥有「个人中心」内置菜单（profile）的菜单权限；内置超管 admin 绕过。
 */
@HTTPController({ path: '/api/profile' })
export class ProfileController {
  @Inject()
  private readonly profileService: ProfileService;

  @Inject()
  private readonly permissionService: PermissionService;

  /** 本人资料（姓名、账号、部门、手机、邮箱） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async get(@HTTPContext() ctx: Context): Promise<ApiEnvelope<ProfileInfo>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'profile');
    return success(await this.profileService.getProfile(ctx.currentUser!));
  }

  /** 修改本人资料（姓名/手机/邮箱；请求体中的他人标识与特权字段被忽略） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '' })
  async update(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<ProfileInfo>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'profile');
    return success(await this.profileService.updateProfile(ctx.currentUser!, body));
  }

  /** 修改本人密码（需提供正确原密码；成功后旧密码失效） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/password' })
  async changePassword(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'profile');
    await this.profileService.changePassword(ctx.currentUser!, body);
    return success(null);
  }
}

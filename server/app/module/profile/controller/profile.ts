import { HTTPBody, HTTPContext, HTTPController, HTTPMethod, HTTPMethodEnum, Inject, type Context } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { ProfileService, type ProfileInfo } from '../service/ProfileService.ts';

/**
 * 个人中心接口（/api 前缀，统一响应 { code, message, data }）。
 * 仅需登录且仅作用于当前令牌用户本人（无 :id 路径参数；请求体中的他人标识/特权字段被忽略）。
 * 「个人中心」菜单图标受菜单权限控制（桌面图标来自 /api/menus/mine），接口本身不做菜单权限校验。
 */
@HTTPController({ path: '/api/profile' })
export class ProfileController {
  @Inject()
  private readonly profileService: ProfileService;

  /** 本人资料（姓名、账号、部门、手机、邮箱） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async get(@HTTPContext() ctx: Context): Promise<ApiEnvelope<ProfileInfo>> {
    return success(await this.profileService.getProfile(ctx.currentUser!));
  }

  /** 修改本人资料（姓名/手机/邮箱；请求体中的他人标识与特权字段被忽略） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '' })
  async update(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<ProfileInfo>> {
    return success(await this.profileService.updateProfile(ctx.currentUser!, body));
  }

  /** 上传/更换本人头像（multipart 单文件：jpg/png/webp ≤2MB；头像文件归入系统归档） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/avatar' })
  async uploadAvatar(@HTTPContext() ctx: Context): Promise<ApiEnvelope<ProfileInfo>> {
    const files = (ctx.request.files ?? []).map((file) => ({
      filepath: file.filepath,
      filename: file.filename,
      mime: file.mime,
    }));
    try {
      const info = await this.profileService.uploadAvatar(ctx.currentUser!, files, ctx.app.config.fileStorage.dir);
      return success(info);
    } catch (error) {
      await ctx.cleanupRequestFiles();
      throw error;
    }
  }

  /** 恢复默认头像（软删当前头像文件并清空引用；幂等） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/avatar' })
  async removeAvatar(@HTTPContext() ctx: Context): Promise<ApiEnvelope<ProfileInfo>> {
    return success(await this.profileService.removeAvatar(ctx.currentUser!));
  }

  /** 修改本人密码（需提供正确原密码；成功后旧密码失效） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/password' })
  async changePassword(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.profileService.changePassword(ctx.currentUser!, body);
    return success(null);
  }
}

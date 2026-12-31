import { HTTPBody, HTTPContext, HTTPController, HTTPMethod, HTTPMethodEnum, Inject, type Context } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { SettingsService, type UserSettings } from '../service/SettingsService.ts';

/**
 * 设置接口（/api 前缀，统一响应 { code, message, data }）。
 * 仅需登录且仅作用于当前令牌用户本人（无 :id 路径参数；请求体中的 userId/id 等他人标识被忽略）。
 * 「设置」菜单图标受菜单权限控制（桌面图标来自 /api/menus/mine），接口本身不做菜单权限校验。
 */
@HTTPController({ path: '/api/settings' })
export class SettingsController {
  @Inject()
  private readonly settingsService: SettingsService;

  /** 当前用户偏好设置（主题、桌面偏好、待办浮窗开关；未设置时返回默认值） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async get(@HTTPContext() ctx: Context): Promise<ApiEnvelope<UserSettings>> {
    return success(await this.settingsService.getSettings(ctx.currentUser!));
  }

  /** 更新当前用户偏好设置（部分更新；字段合法值校验；仅作用于本人） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '' })
  async update(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<UserSettings>> {
    return success(await this.settingsService.updateSettings(ctx.currentUser!, body));
  }
}

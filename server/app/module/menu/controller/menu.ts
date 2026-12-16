import { HTTPController, HTTPMethod, HTTPMethodEnum, Inject } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { MenuService, type MenuItem } from '../service/MenuService.ts';

/**
 * 菜单接口（/api 前缀，统一响应 { code, message, data }）。
 * 需登录（auth 中间件校验 Bearer 令牌）。
 */
@HTTPController({ path: '/api/menus' })
export class MenuController {
  @Inject()
  private readonly menuService: MenuService;

  /** 当前用户可见的菜单（桌面图标数据源；按排序值升序） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/mine' })
  async mine(): Promise<ApiEnvelope<MenuItem[]>> {
    return success(await this.menuService.listVisibleMenus());
  }
}
